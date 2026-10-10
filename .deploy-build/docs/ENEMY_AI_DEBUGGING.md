# Gegner-AI: eingefrorene Gegner und der Leichen-Teleport

Zwei Bugs, beide 2026-09-29 gefunden und behoben. Beide erzeugten ein Bild, das man
leicht für ein und dasselbe Problem hält — sie hatten aber nichts miteinander zu tun.
Genau das ist die Lektion, deshalb stehen beide hier zusammen.

Symptombild bei beiden: Der Gegner dreht sich zum Spieler und bewegt sich nicht.
Das ist der *Falleffekt* des `DummyEnemyVisualSync` — der Blickrichtungs-Fallback
ist „face the local player", also gilt er auch dann, wenn der Gegner null
Geschwindigkeit hat. Man kann einen eingefrorenen Gegner nicht ansehen und nicht
von einem höflich wartenden unterscheiden.

---

## Bug 1 — Der Leichen-Teleport

> „Wenn ich einen Gegner töte, springt einer aus der Nähe in die Leiche rein."

### Ursache

`EntityRegistry` hält die Dense-Indizes lückenlos. `destroy()` ist deshalb ein
Swap-Remove: die Entity mit dem **höchsten** Dense-Index rückt in die Lücke.

Die eigentlichen Entity-Daten liegen aber in sechs Structure-of-Arrays-Puffern
(`PositionStorage`, `VelocityStorage`, `HealthStorage`, `InventoryStorage`,
`AbilityStorage`, `AnimationEffectStorage`), die alle über dieselbe Dense-Nummer
adressiert werden — und die kannte diese Verschiebung nicht. `PositionStorage` hatte
überhaupt keine `destroy`-, `swapRemove`- oder Kompaktierungs-Methode.

Ergebnis: die verschobene Entity las weiterhin die Zeile der toten. Sie erbte
**Position, Geschwindigkeit und `health = 0`**, und `DummyEnemyVisualSync` zeichnete
sie im nächsten Frame dorthin.

### Warum immer der nächste Nachbar

`EntityRegistry.create()` vergibt `dense = activeCount++`. Der höchste Index gehört
also immer der **zuletzt gespawnten** Entity — und die steht bei einer frischen Leiche
am nächsten. Deshalb war es nie zufällig, welcher Gegner betroffen war: bei **jedem**
Kill traf es exakt den Mob, der gerade zuletzt erschienen war.

Bei einem 50er-Pack-Teardown (`despawnDummiesBySource`) sind es 50 Swap-Removes
hintereinander, jeder verschiebt den aktuellen `lastDense`-Bewohner in eine Lücke.

### Fix

- `EntityRegistry.destroyWithSwap()` meldet den Swap als
  `{ vacatedDense, movedFromDense }`. `destroy()` bleibt als Boolean-Wrapper.
- Jedes der sechs Storages bekommt `swapDense(from, to)`.
- `SimulationKernel.destroyEntity()` verdichtet alle sechs — es ist die einzige
  Stelle, die Zugriff auf alle Puffer hat.

**Bei `PositionStorage` sind es vier Pages, nicht eine:** Read/Write × normal/
authoritative. `publish()` tauscht nur die Referenzen, nicht die Bytes, und ein
Aufrufer hält eine lebende Referenz auf die Page, in die er schreibt. Wer nur die
aktuelle Read-Page bewegt, sieht den Teleport eine Frame später wiederkommen.

`InventoryStorage.swapDense` nutzt `copyWithin` über die 40-Slots-breite Zeile. Ein
Off-by-one dort überreicht einem Spieler das komplette Inventar des Nachbarn — der
teuerste Fehlermodus im ganzen Satz.

### Ebenfalls gefunden

- `EntityMigrationSystem` hat `entityRegistry.destroy()` direkt aufgerufen und die
  Verdichtung umgangen. Bekam jetzt einen `destroyEntity`-Port. Nebenbei war dieser
  Pfad auch inhaltlich kaputt: das neue Entity hat den höchsten Dense-Index,
  `destroy(oldHandle)` schiebt es nach `oldDense` — **mit** Verdichtung landet es
  dort korrekt mit dem kopierten State, **ohne** nicht. Die Migration konnte also
  gar nicht funktionieren.
- `healEnemyByVisualEntityId` und `getDummyHealthRatio` lasen den gecachten
  `dummy.denseIndex` von außerhalb der Frame-Schleife. Ein Dense-Index ist kein
  stabiler Bezeichner; nach einer Verdichtung zeigt er auf eine *andere* Entity.
  Lösen ihn jetzt live auf.

Regression: `test/kernel/KernelDenseCompaction.test.ts`.

---

## Bug 2 — Gegner laufen nicht

Zwei voneinander unabhängige Ursachen.

### 2a — Das A*-Totband (die eigentliche Ursache)

`PathfindingSystem._gridToWorld` gibt **Zellmittelpunkte** zurück. Damit ist
`findPath()[0]` die Zelle, in der der Gegner bereits steht — bei `cellSize: 2` bis zu
1,41 m von ihm entfernt.

`DummyEnemySystem.update` prüfte zwei Schwellen auf dieselbe Größe:

```ts
if (wpDist < 0.6) { dummy.pathIndex += 1; }   // zum nächsten Waypoint vorrücken
...
if (dist > 1.0) { /* überhaupt erst Geschwindigkeit erzeugen */ }
```

Für `wpDist ∈ [0.6, 1.0]` gilt **beides nicht**: kein Vorrücken, keine Bewegung.
Und weil `pathRefreshTimer` den Index alle 0,45–0,6 s auf 0 zurücksetzte, war das
permanent und nicht ein Ruckeln.

**Der Beweis.** `__inspectEnemies()` lieferte für alle fünf Horde-Zombies:

| Feld | Wert | Bedeutung |
|---|---|---|
| `vel` | `0.00,0.00` | null Eigenantrieb |
| `pathIndex` | `0` | nie vorrückt |
| `stuck` | `0` | Walkability-Gate unbeteiligt |
| `pathLen` | `2` / `3` | A* lief, Pfade existierten |
| `walkHere` / `walkAtPlayer` | `true` / `true` | Grid war unschuldig |
| `packPortBound` | `false` | Pack-AI nicht beteiligt |

Die nachgerechnete Distanz zur eigenen Zellmitte: **0,81–0,97 m** — alle fünf im
Totband. A* hat gearbeitet, die Pfade existierten, und jeder Gegner ist
pflichtbewusst auf die Zelle gelaufen, in der er bereits stand.

**Fix:** `pathIndex = 1` nach einem Repath (nie die eigene Zelle als Ziel),
begrenzte Vorrück-Schleife statt einzelner `if`, und ein Waypoint näher als 1,0 m
ist kein Ziel mehr — dann greift direkt der Spieler. Damit sind die beiden
Bedingungen komplementär statt überlappend, und das Totband kann strukturell nicht
mehr entstehen.

### 2b — Walkability-Gate und veraltetes Nav-Grid

- `rebuildNavMesh()` lief nur beim Kalt-Build und im Editor-Restore, **nicht** bei
  `clearActiveLevel()` und **nicht** bei `onSceneLoadComplete()`. Nach jedem
  Moduswechsel beschrieb das Grid die *vorherige* Welt. Der Kommentar in
  `ClientWorldRuntimeCoordinator` dokumentierte exakt dieses Symptom bereits als
  bekannte Regression.
- Der Edge-Slide-Probe maß `chaseVel / speed * dt` ≈ **1,6 cm** bei 60 fps. Das testet
  die eigene Zelle des Gegners statt der Nachbarzelle.
- Und `moveVel = (slide - cur) / dt` liefert einen **Einheitsvektor**, weil die
  Division `dt` wegkürzt: ein Gegner mit `moveSpeed` 4 rutschte mit 1 m/s seitlich.
- Der Freeze (`moveVel = 0`) war endgültig, ohne Escape.

**Fix:** `rebuildNavMesh()` in `onSceneLoadComplete()`, Probe = eine Frame-Wanderung
bei echter Geschwindigkeit, Geschwindigkeit bleibt beim Slide erhalten,
`UNSTICK_ESCAPE_SECONDS = 1` als begrenzte Flucht (ein wirklich eingemauerter Gegner
soll auf den Spieler warten — aber „eingemauert" ist ein Urteil über *abgeleitete*
Daten, und ein Levelwechsel kann es unter einem unbewegten Gegner widerrufen).

---

## Bug 3 — Die unsichtbare Hitbox

> „Sie laufen auf mich zu, kommen aber nicht an — als wäre da eine unsichtbare
> Hitbox. Laufe ich auf einen zu, greift er mich an."

### Ursache

Rein eine Frage der Geometrie, keine schlechte Zahl:

| | Wert | Quelle |
|---|---|---|
| Spieler-Kollisionsradius | 0,80 m | `PhysicsConstants.ts:27` |
| Mob-Kollisions-Halbbreite (1x) | 0,595 × 0,88 = 0,524 m | `enemyCollisionBox()`, `DummyEnemySystem.ts:3511` |
| **Kollisions-Minimalabstand der Zentren** | **1,324 m** | Summe |
| `MELEE_REACH` | 1,80 m | `DummyEnemySystem.ts` |

Der Collision-Resolver lässt die beiden Zentren **nie** näher als 1,324 m
zusammenrücken, egal was die Absicht des Mobs ist. Zwischen „physisch so nah wie
möglich" und „darf zuschlagen" bleiben damit **0,48 m**, und die Separation gibt
genau die aus.

Ein Mob an der Front des Rings wird von jedem Nachbarn hinter und neben ihm nach
außen geschoben (`SEP_RADIUS = 1.62`, `SEP_STRENGTH = 3.5`, All-Pairs). Der Ring
stabilisiert sich dort, wo die Summe nach außen die Verfolgung nach innen ausgleicht —
und das ist außerhalb der Reichweite. Der Mob presst sich dann dauerhaft gegen eine
Kollisionsbox, die er nie passieren kann, während der Nahkampftest sagt, er sei zu
weit weg.

Für den Spieler ist das eine unsichtbare Wand mit Gegnern dahinter, und man muss
selbst auf einen zulaufen, damit er zuschlägt.

### Fix

Separation wird **innerhalb der Nahkampfreichweite ausgeblendet**, nicht abgeschaltet:
linear von voller Stärke bei `1,6 × MELEE_REACH` (2,88 m) bis null bei `MELEE_REACH`.
Abgeblendet statt abgeschaltet, damit der Ring beim Anlaufen seine Form behält und
nicht als ein überlappender Punkt ankommt.

Innerhalb der Reichweite ist Kontakt das Ziel und der Kollisionskörper des Spielers
die Grenze, die ihn erzwingt — Separation hat dort nichts beizutragen außer den Mob
genau in der einen Distanz zu halten, in der er nicht zuschlagen kann.

**Randnotiz zum Mech-Durchbruch im Test:** `test/client/engine/gameplay/systems/PathfindingSystem.test.ts`
behauptet `expect(path[0]).toEqual(start)`. Das gilt nur für `cellSize: 1`, wo das
Start-Element zufällig ein Zellmittelpunkt ist. Der Test prüft einen Zufall, nicht den
Vertrag — deshalb hat er Bug 2a durchgelassen.

---

## Bug 4 — Der Spieler wird als Mauer in die Karte eingebacken

> Nach Bug 2/3 fix: „Sie laufen auf mich zu, bleiben aber 2 m vor mir stehen und
> kreisen."

### Ursache

`PathfindingSystem.rebuildFromStaticColliders` rastert **jede** Entity mit Collider
in das Nav-Grid ein — mit einer einzigen Ausnahme: `aiController`. Diese Ausnahme
ist genau richtig begründet (ein Mob bewegt sich, seine Zelle ist eine Position und
kein Hindernis), aber der Spieler hat **kein** `aiController` — das gehört den Mobs
— und fiel damit durch.

Ergebnis: der Collider des Spielers wurde als Wand an der Stelle eingebacken, an der
er beim letzten Grid-Aufbau stand. Und das kostet mehr als eine Nav-Störung:

- `findPath` liefert **einen leeren Pfad**, sobald ein Endpunkt blockiert ist. Jeder
  Gegner mit dem Spieler als Ziel verliert damit seinen Pfad komplett und fällt auf
  eine gerade Linie zurück.
- Der Walkability-Gate lehnt dann die letzten Meter ab, also nimmt der Gegner den
  Edge-Slide — **senkrecht** zur Richtung zum Spieler.
- Das Ergebnis ist ein Ring aus Gegnern, der mit voller Geschwindigkeit um eine
  blockierte Zelle inmitten offener Fläche kreist und sich nicht nähert.

Die Tabelle hat es wörtlich gezeigt: `walkAtPlayer: false`, `pathLen: 0`,
`pathIndex: 0`, und die `vel`-Vektoren standen **senkrecht** auf der radialen Richtung
zum Spieler. `stuck: 0` — der Gate hielt sie nicht fest, er schob sie nur seitlich.

Und die Löcher blieben, nachdem der Spieler weitergegangen war, weil nichts neu
rastert wurde.

### Fix

`localPlayer` steht jetzt neben `aiController` auf der Ausschlussliste.

**Warum nicht `collider.isStatic` als Kriterium?** Die Komponente existiert und ist
genau das richtige Konzept, aber sie hat den Default `false`. Ein Gate auf
`isStatic === true` würde jeden authored Level-Collider verlieren, der ohne das Flag
erzeugt wurde — die Welt wäre komplett begehbar und Gegner liefen durch Wände. Die
korrekte Antwort hängt davon ab, wie jedes Level im Repo seine Boxen baut, und das
ist keine Frage, die diese Funktion stillschweigend beantworten sollte.

Ausschließen statt Filtern ist die sichere Richtung: eine fehlende Ausschlussregel
kostet ein Loch — genau diesen Bug. Eine falsche zusätzliche kostet höchstens einen
Pfad, der einem Hindernis zu nah kommt, und der Walkability-Gate prüft danach immer
noch die echte Geometrie.

---

## Nachtschlag 1 — Der Mob klebt am Spieler (Design-Lücke, kein Bug)

> „Sie laufen in mich rein und attackieren, dabei werde ich noch ein bissl
> gepusht. Kann man machen, dass der Mob eine Sekunde nach dem Angriff zurückgeht?
> Wir müssen ja auch ausweichen können."

**Kein Bug, sondern eine Lücke — und die ist eindeutig zugeordnet.** Das Frontier-Pack
hat dafür einen `disengageTimer` und die Zustände `SENTINEL_WATCH` / `RETURNING`.
Horde-Gegner laufen nie durch dieses System (`packPortBound: false`), also kannten sie
die Mechanik nicht: Der A\*-Zweig hatte **gar kein** Nachschwing-Verhalten.

Die Ursache des Klebens ist dieselbe Geometrie wie in Bug 3:

- Kollisions-Minimalabstand der Zentren: **1,324 m**
- `MELEE_REACH`: **1,80 m**

„In Reichweite" und „in Kontakt" sind damit **dauerhaft derselbe Zustand**. Der Mob
holt nie Luft, der Spieler bekommt nie einen Moment, in dem Weggehen etwas bringt, und
jede Begegnung entartet zum Schubduell auf Kontaktdistanz.

### Umsetzung

`meleeCooldown` **ist** das Rückzugsfenster, kein zweiter Timer daneben. Es wird nach
einem gelandeten Schlag auf 1,2 s gesetzt und ohnehin schon pro Frame heruntergezählt —
und ein Schlag ist genau das Ereignis, das Erholung verdient. Ein paralleler Timer wäre
eine zweite State-Menge, die mit dem Cooldown im Schritt bleiben müsste, ohne Gewinn.

- Rückzugsrichtung: **vom Spieler weg**, Tempo 0,4 × eigene Geschwindigkeit — ein
  Nachschwing, kein Weglaufen. Die Blickrichtung bleibt auf den Spieler, damit es sich
  wie der Abschluss eines Schlags liest und nicht wie ein Umherirren.
- Austritt bei 1,15 × `MELEE_REACH` (2,07 m). Die **Distanz lässt sich nicht halbieren**,
  der Wert hat eine Untergrenze bei 1,0: bei Austritt genau auf `MELEE_REACH` parkt
  der Mob auf der Schwelle, an der der Nahkampftest umschaltet, ohne sichtbare Lücke zum
  Reagieren. Die Hälfte des ursprünglichen 1,35 wären 0,75 — **innerhalb** der
  Reichweite, wo der Mob gar nicht erst herausgeht. Das Gefühl „zu doll" kam deshalb
  vom **Tempo** (0,55): der Mob überquerte die Lücke in wenigen Frames, und ein ganzer
  Ring tat das gleichzeitig, sodass es sich wie ein koordinierter Rückzug las statt wie
  der Abschluss eines Schlags.
- `chaseVel` wird mitgesetzt, nicht nur `moveVel`. Es ist der No-Separation-Fallback des
  Walkability-Gates; bliebe es mit der **einwärts** gerichteten Verfolgung geladen, würde
  der Rückzug genau dann aufgehoben, wenn der Mob an einer Wand steht — dem einzigen
  Moment, in dem er funktionieren muss.

### Warum das erst nach den vier Bugs sinnvoll war

Vor Bug 3/4 hätte man ein Nachschwing-Verhalten gebaut und damit ein drückendes Problem
wegoptimiert, das durch die 1,324-m-Lücke und den eingebackenen Spieler-Collider
verursacht war. Die Reihenfolge war hier nicht kosmetisch.

---

## Lehre

**Ein Symptom hat hier nicht eine Ursache.** Bug 1 und Bug 2a erzeugten dasselbe
Bild, waren aber unabhängig — und der Walkability-Gate wäre auch nach Behebung von
Bug 2a nicht aufgefallen.

**Diagnose über Zustandsdaten, nicht über den sichtbaren Effekt.** Die sichtbaren
Effekte der vier möglichen Mechanismen sind nicht unterscheidbar. Jeder Fehlschluss
kostete einen Rebuild-und-Reload-Zyklus und sah genauso aus wie der vorherige.

Deshalb gibt es `__inspectEnemies()` (in `bootstrapClientRuntime.ts`, F12 in der
Konsole). Es liefert pro Gegner Position, `vel`, `stuck`, `pathLen`, `pathIndex`,
`walkHere`, `walkAtPlayer` — und hat den Fall in einem einzigen Durchgang aufgelöst.

```js
__inspectEnemies()          // alle lebenden Gegner
__inspectEnemies(20)        // nur im Umkreis von 20 m
```

---

## Nebenbefunde, die absichtlich so geblieben sind

- **Packlose Mobs bekommen vom Pack-System keine Antwort mehr.** `syncMob`
  registriert jeden lebenden Dummy, auch horde- und `spawnArmy`-Mobs, mit
  `packMember: false` → `NO_PACK` + Default-State `PASSIVE_WANDER`. `PASSIVE_WANDER`
  gab `(0, 0)` mit `true` zurück — und `true` ist eine Zusage über die Bewegung, also
  übersprang `DummyEnemySystem` seinen kompletten A*-Zweig. `RETURNING` hatte den
  `NO_PACK`-Guard schon, `PASSIVE_WANDER` nicht. Im Horde war das **nicht** die
  Ursache (`__getPackStats` meldete `total: 0`), der Guard bleibt aber, weil er
  objektiv richtig ist.
- **Mobs sind solide Kollisionskörper** (`casEntries` in `update()`). Ein stehender
  Ring ist deshalb eine Wand, die den Spieler Wegschiebt — kein eigener Bug, das
  verschwindet von selbst, sobald sie laufen.
- **Leichen werden nicht bewegt.** `update()` springt bei `isDead` raus und ruft nur
  noch `updateDeathFeedback` auf, also läuft eine Leiche nicht weiter. Sie bleibt für
  `corpseBlockerTimer` (0,75 s) in `liveDummyPositions`, damit sie lebende Nachbarn
  noch wegschiebt — das ist Absicht und dokumentiert.
- **`PathfindingSystem.test.ts` behauptet `expect(path[0]).toEqual(start)`** — das
  gilt nur für `cellSize: 1`, wo das Start-Element zufällig ein Zellmittelpunkt ist.
  Der Test prüft einen Zufall, nicht den Vertrag, und hätte den Bug durchgelassen.

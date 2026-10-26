# Gameplay-Plan — Kampf, Erkundung, Map-Gen, Airdash-Geheimnis-Charm

**Stand:** 2026-10-25 — Plan-Mode, keine Quellcode-Änderungen.
**Zielmodus:** Aurelia Frontier Multiplayer (server-authoritativ), da der Nutzer Boss-Telegrafie und Interrupts explizit im Multiplayer kontextualisiert.
**Plan-Datei:** `.kilo/plans/1792956083000-gameplay-kampf-exploration-mapgen-plan.md`

---

## 1. Kritische Bestandsaufnahme (was der Engine schon kann / was fehlt)

### Vorhanden (Engine-Fakten, keine Annahmen)

| Bereich | Datei | Was existiert |
|---|---|---|
| Fähigkeiten / GAS | `client/src/2-systems/gameplay/systems/gas/AbilitySystem.ts` | Cooldowns, Kosten, Delivery (Hitscan/Projectile/AoE/Summon/Charge/Beam), `onHitEffectIds`, `onCastEffectIds`, `ReactionKind` (knockback/pull/chain/lifesteal/shield/execute/mark/critBonus/blink/hazard/selfEffect), `ChargeConfig` (maxSeconds, releaseDelay, moveScale, holdThroughDamage, aimRange, targetMode, radius, knockback), server-authoritatives Gameplay-Command |
| Kampfdaten | `packages/shared-contracts/src/gameplay/CombatTypes.ts` | `EffectTemplate` (Instant/Duration/Passive, duration, tickInterval, modifiers, tags), `AttributeModifier` (Add/MultiplyBase/MultiplyTotal), `AttributeKey`, `AbilityTemplate` (delivery, damage, cooldown, reactions, castReactions, visual, projectileFeedback, sourceItemId) |
| Schusskampf | `client/src/2-systems/gameplay/game/CombatSystem.ts` | Hitscan, Fire-Rate-Cooldown, `sendDamage(targetId, amount)` an Server, server validiert und sendet `PLAYER_KILLED` / `DAMAGE_TAKEN` |
| Bewegung-Impulse | `packages/shared-contracts/src/gameplay/ability-movement.ts` | `shield_dash` 25 m/s, `evasive_roll` 7.5 m/s rückwärts; **einzige** Quelle, client & Server lesen dieselbe Zahl |
| Skill-Bau | `packages/shared-contracts/src/gameplay/skillBuild.ts` | `EvolutionGraph`/Nodes/Milestones, `TIER_LEVELS [1,6,12,18,24,30]`, `TOME_TAGS`, `TOME_AFFIXES`, `TomeInstance`, `BuildModifier` (enthält `cast-on-dodge`, `spirit-walk`, `untargetable`), `MOVEMENT_TECHNIQUES` (double-jump, air-push, air-reset, spirit-walk — jede mit `airDashForce: 12`, `airPushForce: 8`; **kein** standalone `air-dash`) |
| Zonen / Inhalt | `packages/shared-contracts/src/world/aurelia-zones.ts` | Biome, `AURELIA_MAP_ID = 'aurelia_frontier'`, Zone-Roster mit Level-Band und Entsperr-Sperre |
| Gegner-Varianten | `packages/shared-contracts/src/gameplay/enemy-variants.ts` | 18 geschlossene `EnemyVariantId` |
| Level-Gen | `client/src/2-systems/gameplay/systems/spawning/ProceduralLevel.ts` | BSP-Raum-Templates, Türme, blockierte Regionen, Props (`enemy`/`item`/`light`/`decoration`), Nav-Mesh-Stempel |

### Fehlend (Lücken zum Nutzer-Vision)

1. **Keine i-Frames**: Dodge/Roll hat keine Unverwundbarkeits-Fenster.
2. **Kein Stun / kein Interrupt**: `ReactionKind` kennt weder `stun` noch `interrupt`; Effekt-Tags wie `'Rooted'` sind statisch, keine Cast-Unterbrechung mit Cooldown-Strafe.
3. **Kein Boss-Telegrafie-System**: Kein AoE-Vorschau-Marker, kein Cast-Burst für Boss-Angriffe, kein Interrupt-Zähler.
4. **Kein Air-Dash als eigene Technik**: `airDashForce` existiert nur als Feld auf anderen Techniken; keine entsperrbare `air-dash` Technik.
5. **Kein Charm "+1 Skill"**: Kein Item-Kontrakt, der einen Skill-Level dauerhaft +1 gibt (aus "undefiniert"/beliebigem Skill).
6. **Keine Straßen- / Jumping-Puzzle-Gen**: `ProceduralLevel` macht Räume, keine Straßennetz-Gen und keine Spring-Puzzle-Segmente.

---

## 2. Entscheidungen (gelöst, mit Begründung)

1. **Target = Frontier Multiplayer.** Boss-Interrupts und AoE-Wipe laufen server-authoritativ; Client zeigt Telegrafie und vorhersagt, Server entscheidet über Erfolg des Interrupts. Begründung: `AbilitySystem` sendet bereits server-authoritative Commands; `CombatSystem.sendDamage` ist das Muster.
2. **Dodge = `evasive_roll` (rückwärts, 7.5 m/s) + i-Frames.** `shield_dash` bleibt gap-closer ohne i-Frames (Commitment). Begründung: `ability-movement.ts` ist bereits die Shared Source für Impulse; i-Frames ergänzt man dort als begleitenden Zustand.
3. **Stun = Effekt-Tag + gesperrte Eingaben/Casts für N Sekunden; Interrupt = Cast-Abbruch + Cooldown-Strafe.** Begründung: `EffectTemplate` + `AttributeModifier` existieren bereits; man braucht nur die zwei neuen `ReactionKind` und die Auswertung in `AbilitySystem._runReactions`.
4. **Boss: Telegrafie über `AbilityVisual.cast` + Boden-AoE-Vorschau; Interrupt-Stufen 2 / 5 / 10; bei Nicht-Erfolg AoE-Wipe um den Boss.** Begründung: Nutzer wünscht genau das als einen Aspekt; `ChargeConfig.releaseDelay` ist das eingebaute "kleine Cast-Zeit"-Fenster für Telegrafie.
5. **Air-Dash = neue `MovementTechnique` mit `id: 'air-dash'`, entsperrbar über Skill-Tree-Node.** Begründung: `MOVEMENT_TECHNIQUES` ist der Shared-Katalog (client rendert Menü, Server validiert); ein eigenständiger Eintrag vermeidet Feld-Überladung auf `double-jump`.
6. **Geheimnis → Charm (+1 Skill):** Air-Dash erreicht erhöhte Plattform; dort liegt ein Item (`charm_skill_plus_one`), das beim Equip den Level eines (beliebigen/definierten) Skills um +1 hebt, modelliert als `TomeInstance`-ähnlicher Charm mit `grantedAbilityId` + Level-Bonus. Begründung: `skillBuild.ts` hat bereits `TomeInstance`, `TOME_TAGS`, `SkillProgress`; der Charm ist ein neues Item-Template, das auf `SkillProgress.allocatedPoints`/`level` schreibt.
7. **Straßen-Gen + Jumping Puzzles als separate Generator-Pässe über `ProceduralLevel`-Room-Templates.** Straßen = geräumte Korridor-Templates mit `tag: 'road'`; Jumping Puzzles = Plattform-Rooms mit Lücken, die Air-Dash erfordern. Begründung: `ProceduralLevel` unterstützt bereits Templates, Türme, Props und Nav-Mesh; neue Tags/Templates reichen.

---

## 3. Kampfplan (Dodge, i-Frames, Interrupt, Stun, Boss, Multiplayer)

### 3.1 Dodge + i-Frames
- `ability-movement.ts`: Dodge-Impulse bleibt (Roll 7.5 m/s rückwärts). Neuer begleitender Zustand `dodgeIframesMs` (z. B. 300 ms) — wird im `AbilitySystem` beim Auslösen von `evasive_roll` gesetzt und in der Gesundheits-/Schadens-Prüfung abgefragt.
- `CombatTypes.ts`: kein neuer Vertrag nötig; i-Frames ist ein transienter Casters-Zustand (nicht serialisiert, nur Predictions-Loop).
- Multiplayer: Client setzt i-Frames lokal bei Roll-Press; Server validiert den Roll-Cast und bestätigt; Schaden während i-Frames wird vom Server verworfen (Reconciliation).
- **Fun-Quelle:** Dodge ist Ausweg aus Boss-AoE; falsches Timing = Treffer. Commitment durch Rückwärts-Richtung (kein gap-closer).

### 3.2 Stun
- `CombatTypes.ts`: `ReactionKind` um `'stun'` erweitern; `AbilityReaction.duration` = Stun-Sekunden.
- `AbilitySystem.ts`: `_runReactions` wertet `stun` aus → setzt Casters/Ziel-Zustand `stunnedUntilMs`; währenddessen `AbilitySystem._passesCastGate` = false und Bewegungs-Input gedämpft.
- `EffectTemplate`: Stun als Dauer-Effekt mit `tags: ['Stunned']`.
- Multiplayer: Server stunt, broadcast an alle Clients; Clients zeigen Stun-UI (Symbol + Restzeit).
- **Fun-Quelle:** Stun unterbricht Boss-Casts (Interrupt) und setzt Combos; Spieler fühlen Kontrolle, nicht nur Schaden.

### 3.3 Interrupt
- `CombatTypes.ts`: `ReactionKind` um `'interrupt'` erweitern; `AbilityReaction.amount` = Interrupt-Punkte (1 Treffer = 1 Punkt); `AbilityTemplate.cooldownGroup` für gemeinsame Bucket.
- `AbilitySystem.ts`: Boss hat `interruptCapacity` (2/5/10 je nach Phase). Jeder erfolgreiche Interrupt-Treffer zählt hoch; bei Erreichen der Kapazität wird der laufende Boss-Cast abgebrochen + Cooldown-Strafe (z. B. 2×). Bei Nicht-Erreichen vor Cast-Ende → AoE-Wipe.
- Multiplayer: Interrupt-Zähler serverseitig (ein Boss, alle Spieler teilen sich den Zähler → Koordination). Clients sehen Fortschrittsbalken über dem Boss.
- **Fun-Quelle:** Kooperative Unterbrechung ("wir müssen 5 mal treffen"), kein reines Schaden-Abziehen.

### 3.4 Boss-Telegrafie + Multiplayer-AoE-Wipe
- `CombatTypes.ts` / `AbilityVisual`: Boss-Angriffe nutzen `charge` (ChargeConfig) mit `releaseDelay` (Telegrafie) + `aoe` mit `radius` und Boden-Vorschau-Marker (VfxSystem preset).
- `AbilitySystem.ts`: Boss-Cast spawnt Boden-Marker für `releaseDelay` Sekunden; Schaden landet erst danach. Spieler können ausweichen (Dodge/i-Frames) oder interrupten.
- AoE-Wipe: Wenn Interrupt-Zähler unter Kapazität bis Cast-Ende bleibt, feuert Boss `aoe` mit `radius` = "um ihn" (groß) und hohem Schaden → allen Spielern in Radius (außer i-Frames).
- Multiplayer: Alle Spieler sehen dieselbe Telegrafie (server-deterministische Position/Zeit); kein Client-Side-Cheating der Marker-Position.
- **Fun-Quelle:** Lesbare Angriffe, faire Ausweich-Chance, kooperative Unterbrechung statt One-Shot-Frustration.

### 3.4.1 Wo der Spaß im Spielmodus entsteht (kritisch)
- **Nicht** im reinen Schadenszahlen-Abziehen. Spaß entsteht an:
  1. **Lesbarkeit:** Telegrafie sagt an, was kommt (Spieler kann reagieren).
  2. **Commitment:** Dodge ist rückwärts und kostet Position; Charge zwingt zum Stillstehen/Verlangsamen.
  3. **Kooperation:** Interrupt-Zähler erfordert abgestimmtes Treffen (Multiplayer).
  4. **Build-Ausdruck:** Skill-Tree + Charm + Tomes lassen den Spieler den Boss auf seine Weise lösen (Burst vs. Sustain vs. Kontrolle).

---

## 4. Erkundungsplan

- **Kern-Mechanik:** Unbekannte Orte lohnen sich, weil sie Skill-Progression liefern (Tomes, Charm, Fähigkeits-Punkte), nicht nur Beute.
- **Discovery-Lock:** `aurelia-zones.ts` hat bereits Zone-Entsperr-Sperre ("durch Gehen freischalten"). Erkundung schaltet neue Zonen frei → neue Level-Bands.
- **Geheimnisse:** Versteckte Plattformen/Sprünge (Jumping Puzzles) belohnen mit Charm/Item. Air-Dash als Schlüsselfähigkeit macht Erkundung ability-gated (Metroidvania-light).
- **Sichtbarkeit:** Geheimnisse werden durch visuelle Hinweise angekündigt (Farbe, Partikel, leichte Plattform), nicht durch raten.
- **Multiplayer:** Erkundete Geheimnisse sind pro Session geteilt (alle sehen den Chest), Loot ist instanziert pro Spieler (kein Loot-Steal).
- **Umsetzung:** Kein neues System; bestehende `ProceduralLevel`-Props (`item`, `decoration`) + `SpawnPointComponent` + `TriggerVolumeComponent` für Betreten der Geheimzone.

---

## 5. Map-Generationsplan (Straßen + Jumping Puzzles)

### 5.1 Straßen (Roads)
- **Generator-Pass:** Nach der BSP-Raum-Generation (`ProceduralLevel.generate()`) wird ein Straßennetz über Korridor-Templates mit `tag: 'road'` gelegt.
- **Road-Template:** Breite Korridore (z. B. 6–10 m), blockierte Regionen nur an Kanten, Props = Straßenlaternen (`light`), keine Feinde im Innenbereich (sichere Zone) oder vereinzelte Patrouillen.
- **Anbindung:** Jede Straße verbindet zwei Zone-Zentren; Zone-Übergang nur über Straße (gesteuerte Progression).
- **Determinismus:** Seed-basierte Auswahl aus `RoomTemplate`-Katalog (wie bestehender Level-Gen), keine Zufalls-Math außerhalb des Determinism-Shim.

### 5.2 Jumping Puzzles
- **Puzzle-Room:** `RoomTemplate` mit Plattformen in unterschiedlicher Höhe, Lücken zwischen ihnen, Air-Dash erforderlich für weite Lücken.
- **Nav-Mesh:** Plattformen sind für Boden-Nav-Mesh blockiert (Feinde laufen nicht darauf), Luft-Positionen sind erlaubte Spieler-Ziele.
- **Belohnung:** Am Ende steht das Geheimnis-Item (Charm). Fehlsprung = Fall in unteren Bereich (kein Tod, Rücksetzer).
- **Tags:** `tags: ['puzzle', 'air-dash-required']` für gewichtete Auswahl und späteres Debugging.
- **Multiplayer:** Puzzle ist kollisionsgleich für alle; kein Spieler blockiert den anderen (kein Körper-Kollision zwischen Spielern auf schmalen Plattformen).

---

## 6. Airdash → Geheimnis → Charm ("+1 Skill aus undefiniert") Kette

1. **Air-Dash freischalten:** Skill-Tree-Node (Evolution-Graph einer Mobilitäts-Skill, z. B. `spirit-walk` oder neuer Node) entsperrt `MovementTechnique 'air-dash'` mit `airDashForce` aus `skillBuild.ts`.
2. **Sprung-Puzzle:** Spieler nutzt Air-Dash, um Lücke zu höherer Plattform zu überwinden (Jumping Puzzle, §5.2).
3. **Geheimnis:** Oben liegt ein Sockel mit Item `charm_skill_plus_one` (sichtbar durch visuellen Hinweis).
4. **Charm-Effekt:** Beim Equip hebt der Charm den Level **eines** Skills um +1 (definiert beim Charm-Instanziieren, z. B. das Skill, das den Air-Dash selbst freigeschaltet hat — "skillt in die gleiche Richtung"; alternativ beliebiger aktiver Skill des Spielers, der unter Max-Level ist).
5. **Vertrag:** Neues Item-Template in `CombatTypes.ts` (`ItemCategory.Accessory`, `equipSlot: 'Offhand'` oder neu `Charm`), `grantedAbilities` oder ein neuer `charmBonusSkillId` + `charmBonusLevels: 1`; `SkillProgression` schreibt auf `SkillProgress.level` (nicht auf `allocatedPoints`, da es ein Bonus ist, kein ausgegebener Punkt).
6. **Multiplayer:** Charm ist instanziierter Loot; Server validiert Equip und Level-Bonus; Client previewt den resolved Build (`ResolvedSkill.revision` inkrementiert).

> "Vom undefiniert": Der Charm bindet sich nicht an einen festen Skill, sondern an den höchsten/nutzenden aktiven Skill des Trägers (oder den zuletzt verwendeten). Das bleibt lesbar im Tooltip.

---

## 7. Aufgabenliste (implementierbar, sequenziell)

1. `CombatTypes.ts`: `ReactionKind` um `'stun'` und `'interrupt'` ergänzen; `AbilityReaction` Felder prüfen (`duration` für Stun, `amount` für Interrupt-Punkte).
2. `AbilitySystem.ts`: Stun-Zustand (`stunnedUntilMs`) in `_passesCastGate` und Bewegungs-Dämpfung; Interrupt-Auswertung mit Kapazität und Cooldown-Strafe; Cast-Abbruch.
3. `ability-movement.ts`: i-Frames-Zustand bei `evasive_roll`; Schadens-Verwerfung während i-Frames (Server).
4. `CombatSystem.ts` / `AbilitySystem.ts`: Boss-Telegrafie (`ChargeConfig.releaseDelay` + Boden-AoE-Vorschau-Marker); Interrupt-Fortschritt an Clients broadcasten; AoE-Wipe bei Nichterreichen.
5. `skillBuild.ts`: Neue `MovementTechnique 'air-dash'` mit `airDashForce`; optionaler Skill-Tree-Node zur Entsperrung.
6. `CombatTypes.ts`: Charm-Item-Template (`charm_skill_plus_one`) mit Skill-Level-+1-Kontrakt.
7. `SkillProgression` / `AbilitySystem`: Charm-Equip schreibt `SkillProgress.level + 1`; `ResolvedSkill.revision` inkrementiert; Client-Preview.
8. `ProceduralLevel`: Road-Templates (`tag: 'road'`) + Puzzle-Room-Templates (`tag: ['puzzle','air-dash-required']`) mit Plattformen und Lücken; Nav-Mesh-Blockierung für Plattformen.
9. `aurelia-zones.ts`: Zone-Verbindung über Straßen (Zone-Entsperrung hinter Straßen-Übergang) — optional, nur wenn neue Zonen nötig.
10. Tests: Stun unterbricht Cast; Interrupt-Zähler 2/5/10 löst Abbruch oder Wipe aus; i-Frames verwirft Schaden; Air-Dash erreicht Geheim-Plattform; Charm hebt Skill-Level; Straßen verbinden Zonen.

---

## 8. Abnahme / Validation (Nachweise, keine Behauptungen)

```
npm run type-check                        # server + client
npm run validate:architecture             # inkl. doctrine gate
npm run validate:doctrine                 # 0 errors
npx vitest run --config test/vitest.config.ts test/   # grün (ausser die 8 pre-existing bekannten Red)
npm run dev:client                        # live-Check im Editor (wiederholen nach Hot-Reload im selben Eval-Block)
```

Jeder Fix aus §3/§6 bekommt einen Regressionstest (doctrine-Shape: "later pass silently undid a builder" vermeiden — z. B. i-Frames-Zustand nicht durch späteren Schadens-Pass überschreiben lassen).

---

## 9. Offene Fragen (mit Empfehlung)

| Frage | Empfohlene Antwort | Entscheidung noch offen? |
|---|---|---|
| Welcher Skill soll vom Charm +1 bekommen? (fest oder frei?) | Der zuletzt verwendete aktive Skill des Trägers, capped auf `maxLevel`; Tooltip nennt ihn. | Offen — Empfehlung oben |
| Air-Dash-Node an welche bestehende Skill hängen? | `spirit-walk` (Schatt/Mobilität) oder neuer eigenständiger Node im Skill-Tree Tier 2–3. | Offen |
| i-Frames-Dauer (ms)? | 300 ms (lesbar, nicht zu lang für Multiplayer-Fairness). | Offen |
| Boss-Interrupt-Kapazität pro Phase (2/5/10)? | Phase 1 = 2, Phase 2 = 5, Phase 3 = 10. | Offen (Nutzer nannte alle drei als Stufen) |

> Sobald diese bestätigt sind, ist der Plan implementierbar. Keine der Fragen blockiert die Aufgabenliste §7 — die empfohlenen Werte können als Defaults aufgenommen und später getunt werden.

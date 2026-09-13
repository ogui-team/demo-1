# EDITOR HEALTH SCORECARD — v0.3.1 Engine Base

**Audit Date:** September 13, 2026
**Auditor:** System- & Tooling-Architekt (automated pass)
**Scope:** Editor subsystem under `client/src/4-runtime/editor/` (26 files), ModeManager/EngineController mode switching, camera authority, selection/gizmos, scene snapshotting, editor test & tooling basis.
**Method:** Static layer validators + browser-based scorecards (subsystems/project-sweep vs. live dev server) + Vitest editor suites + targeted code review. No production code changed.

---

## GESAMT-SCORE DES EDITORS

# **71 / 100 — GELB**

Production editor flows are demonstrably functional (browser scorecards 15/15 PASS, 41/41 systems registered, zero layer violations), but the automated regression safety net for the editor is broken (5 of 9 editor test files dead) and scene-state snapshotting is semantically hollow.

---

## TABELLE DER EDITOR-SUBSYSTEME

| # | Systemname | Status | Health | Hauptproblem |
|---|------------|--------|--------|--------------|
| 1 | **Mode-Switching (EngineController + ModeManager)** | 🟢 GRÜN | 90% | `console.log`-Spam in ModeManager (applyMode/save/restore); `sceneState`-Feld wird nie gepflegt |
| 2 | **Kamera-Autorität (CameraStateAdapter + CameraState)** | 🟢 GRÜN | 95% | Keine — v0.3.1-Reparatur vollständig (SSOT in `1-kernel/core/CameraState.ts`, `canWriteCamera`-Guards, strukturelle Capability-Checks, Snapshot-Stack) |
| 3 | **Entity Selection (SelectionSystem)** | 🟡 GELB | 70% | `private modeManager: any` (Zeile 52) — Rest-Altlast; zugehöriger Test lädt nicht mehr |
| 4 | **Gizmos (GizmoSystem + TransformGizmo)** | 🟡 GELB | 60% | Produktion ok (Rauch-Tests + Scorecard), aber beide Unit-Tests durch stale Import-Aliase tot |
| 5 | **ComponentInspector** | 🟡 GELB | 65% | Test-Mock veraltet: `onEntityUpdated` fehlt im Mock (Production-API existiert in EntityManager.ts:393) |
| 6 | **EditorPainterSystem** | 🟡 GELB | 65% | Test-Mock veraltet: `scene.add` fehlt im Scene-Mock (Production braucht THREE.Scene) |
| 7 | **SceneSerializationSystem** | 🟡 GELB | 75% | Eigener Test defekt (erbt Painter-Mock-Bug); Production-Serialisierung selbst ungetestet, aber Scorecard-gestützt ok |
| 8 | **Scene State Snapshotting (Play→Editor)** | 🟡 GELB | 60% | `saveSceneState()` sichert NUR Kamera-Pos/Rotation; `sceneSnapshot: Map` ist toter Code (immer leer); kein Entity/Level-State im Moduswechsel-Pfad |
| 9 | **EditorController** | 🟢 GRÜN | 85% | 4 ungegatede `console.*`-Stellen |
| 10 | **Editor-Tools (WallDrafting, TerrainPen, PrefabPlacement, RoomGrouping, Spline, TriggerVolume)** | 🟢 GRÜN | 80% | Scorecard-Stages e3/e4 PASS, PrefabPlacement+ToolCoordinator-Tests grün; leichte Rest-Logs |
| 11 | **Editor UI (EditorMenu, EditorToolsUI, Docking, Inspector/Hierarchy)** | 🟢 GRÜN | 80% | EditorMenu-RAF-FPS-Regression bereits gefixt (Commit 6960baf); Scorecard e2/e5 PASS |
| 12 | **Editor-Test- & Tooling-Basis** | 🔴 ROT | 40% | 5/9 Editor-Test-Dateien nicht lauffähig; BootstrapLifecycle-Test erwartet nichtexistierende API; Encoding-Defekt in ModeTransitionManagerCoverage |

### Evidenz-Basis (automatisiert erhoben)

| Tool | Ergebnis |
|------|----------|
| `subsystems-scorecard.mjs` (Chromium, live) | **15/15 PASS** — u.a. e1 P-Toggle in Editor-Modus, e2 Editor-HUD, e3 WallDrafting, e4 Terrain/Foliage, e5 EditorMenu |
| `project-sweep-scorecard.mjs` (Chromium, live) | **41/41 Systeme registriert**; alle 10 Facade-Getter OK |
| `validate-layer-boundaries.mjs` | **0 Verletzungen** (523 Client-Dateien) |
| `validate-authority-enforcement.mjs` | **OK** — keine verbotenen Writes/Authority-Drift |
| `SDK_DOCTOR_REPORT.json` | PASS (Determinism/Plugin/Config/PublicApi/GoldenPath) |
| Editor-Vitest-Suiten | **5 Dateien rot** (Details P0/P1), EditorRepairSmoke/UndoRedo/ToolCoordinator/PrefabPlacement grün |
| `test/client/runtime` (Modus/Kontext-Umfeld) | 124/125 grün (BootstrapLifecycle: s. P1) |

---

## P0-BLOCKER (Crashes / Unbenutzbar)

**Kein P0-Crash in der laufenden Produktion** — Browser-Scorecards zeigen keine fatalen Fehler im Editor-Flow.

**P0-1 (Prozess-Blocker): Editor-Regressionssuite unbenutzbar — 5 von 9 Test-Dateien tot.**
Ohne diese Suite ist jede Editor-Änderung ein Flug ohne Instrumente. Konkret:
1. `test/client/engine/editor/tools/GizmoSystem.test.ts`, `SelectionSystem.test.ts`, `TransformGizmo.test.ts` — Import `@engine/editor/tools/...` **existiert nicht mehr** (Code liegt in `client/src/4-runtime/editor/tools/`). Suite lädt nicht.
2. `test/client/engine/editor/ComponentInspector.test.ts` — Mock-EntityManager ohne `onEntityUpdated` → TypeError (Production-API: `EntityManager.ts:393`).
3. `test/client/engine/editor/tools/EditorPainterSystem.test.ts` + `SceneSerialization.test.ts` — Scene-Mock ohne `.add()` → TypeError in `createPaintIndicator` (`EditorPainterSystem.ts:296`).

---

## P1-DEFEKTE (Fehlende Bindings / falsche Kontext-Nutzung)

1. **ModeManager-Semantik-Lüge:** `saveSceneState()` speichert nur Kamera-Transform; `sceneSnapshot: Map` + `state.sceneState` sind toter Code. Wer "Scene State Save/Restore" liest, erwartet Entity/Level-Sicherung. `SceneSerializationSystem` existiert, ist aber NICHT in den Play→Editor-Übergang gebunden.
2. **`test/client/runtime/BootstrapLifecycle.test.ts:47`:** erwartet `registry.size` — `TeardownRegistry` (0-foundation) exponiert kein `size`. Entweder API ergänzen (trivial) oder Assertion streichen.
3. **`test/coverage/ModeTransitionManagerCoverage.test.ts`:** (a) Encoding-Defekt — `→` wird als `â†’` verglichen (Datei/Assertion in falscher Codepage gespeichert); (b) erster Test hängt 30 s und reißt die Suite.
4. **SelectionSystem.ts:52 `private modeManager: any`** — letzte `any`-Bindung im Kern-Editor; verletzt die House-Style-Regel "Zero any" und verschleiert den echten ModeManager-Kontakt.
5. **Console-Residuen im Editor-Subsystem: 102 ungegatede `console.*`-Aufrufe** (98 in editor/tools+ui, 4 in EditorController) — House-Style-Regel 4 verletzt; ModeManager-Logs feuern bei jedem Moduswechsel.

---

## EMPFOHLENE REPARATUR-REIHENFOLLE (TOP 3 AKTIONEN)

1. **Editor-Test-Suite wiederbeleben (löst P0-1 + P1-2 + P1-3):**
   Aliase `@engine/editor/*` → `@engine/4-runtime/editor/*` in den drei toten Tests; Mocks um `onEntityUpdated` bzw. `scene.add` ergänzen; `TeardownRegistry.size` ergänzen (oder Test anpassen); Encoding der ModeTransitionManagerCoverage nach UTF-8 fixen. Ziel: 9/9 Editor-Dateien grün als Vorbedingung für alle weiteren Reparaturen.

2. **Scene-Snapshotting ehrlich machen (löst P1-1):**
   Entweder `SceneSerializationSystem` in den Play→Editor-Übergang binden (echter Entity-State-Restore) oder die tote `sceneSnapshot`/`sceneState`-Struktur entfernen und die Methode in `saveCameraState()` umbenennen. Verlust des Editor-Zustands nach einem Playtest ist das teuerste reale Nutzer-Risiko.

3. **Editor-Kern entgifteten (löst P1-4 + P1-5):**
   `SelectionSystem.modeManager: any` auf strukturelles Interface typing (analog `CameraStateStore`-Muster); 102 `console.*` auf gated Diagnostics/`IEngineLogger` umstellen, beginnend bei ModeManager (feuert bei jedem Toggle) und EditorController.

---

*Nächster Schritt nach Freigabe: Umsetzung in dieser Reihenfolge — jede Aktion mit Lauf der wiederbelebten Editor-Suite als Gate.*

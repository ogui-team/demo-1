# Fog & Atmosphere Integration Plan (memory-of-alessa / Silent Hill 3-inspired)

**Goal:** Compare Silent Hill 3's fog module (particle fog with wind, environment settings, fog objects/walls, color/alpha, projection) against our WorldEnvironmentService + fogDefaults + AtmosphericSkyCoordinator, identify gaps, and plan integration where we lack capability.

**This is a plan file only.** No source files are modified by this document.

---

## 1. What Silent Hill 3 has (verified against source)

| Subsystem | Files | What it does |
|---|---|---|
| Fog environment | `src/Fog/fog.h`, `src/Fog/fog.c` | Particle-based fog with wind, environment settings (part size, escape range, max distance, wind def, color, alpha, grid rate, floor Y), fog objects (ID-based lifecycle), fog walls (collision boxes), per-particle movement |
| Fog data | `src/Fog/fogdata.c` | Fog collision setup |
| Lens flare / distortion | `src/Lens/lens_flare.c`, `src/Lens/kari_lf_draw.c` | Lens flare, heat haze distortion |
| Particle effects | `src/Effect/`, `src/Effect2/` | Particle system structure |

**Key patterns (fog.h):**
- `FOG_ENV_DATA`: part size, escape range, floor Y, wind def, alpha, double rate, grid rate, limit Y, limit height
- `FOG_ASM_DATA2`: center position, part size, projection, pixel aspect, near/far clamps, light max/rate/under, fade rate
- `fogSetEnvironment(edata)`: applies a fog environment; wind timer, particle count, color, alpha, double rendering
- `fogSetObj(id, center, size)`: ID-based fog object with lifecycle (add/move/erase)
- `fogSetWall(vector)`: fog wall collision boxes (min/max bounds)
- `fogSetColor(r,g,b,a)`: sets fog color + alpha
- `fogSetProjection(projection)`: sets projection scale for particle sizing
- `fogSetSpeedLevel(speed)`: controls fog movement speed
- Per-particle animation: particles move with wind, fade in/out, clamp to bounds

---

## 2. What our engine already has

| Subsystem | Files | What it does |
|---|---|---|
| Fog defaults | `client/src/2-systems/render/fogDefaults.ts` | FOG_DEFAULTS (color, density), resolveFogAtmosphere(), shouldAdoptFogColorAsSky() |
| World environment service | `client/src/4-runtime/editor/WorldEnvironmentService.ts` | Applies scene.fog (FogExp2), scene.background color, sun angles, gravity; subscribes to engine state 'fog'/'lighting' |
| Atmospheric sky | `AtmosphericSkyCoordinator` | Day/night cycle, sky color, fog density/color over time |
| Fog state subscription | `Engine.subscribeToEngineState('fog', ...)` | Reacts to fog.enabled/color/density state changes |
| MinigameStage fog handling | `client/src/4-runtime/ui/MinigameStage.ts` | Saves/restores scene.fog during minigame stages |

**What we lack vs Silent Hill 3:**
- Per-zone fog environments: no named fog environment definitions (e.g. "hospital fog", "street fog") that can be applied per area
- Fog objects: no ID-based fog objects with size/lifecycle for localized fog patches
- Fog walls: no collision boxes that affect fog rendering (fog blocked by geometry)
- Wind-driven particle fog: no particle-based fog movement; we use three.js FogExp2 (static density gradient)
- Double-pass fog rendering: no double fog layer for denser ground fog
- Light-under fog: no fog that gets lighter/darker based on light position

---

## 3. Decisions (resolved)

**D1 — Scope:** Integrate **per-zone fog environments + localized fog objects** as the transferable pattern from Silent Hill 3. Particle-based fog rendering and fog walls (PS2-specific collision) are *design references only* — our three.js FogExp2 doesn't support per-particle rendering or geometry-based fog occlusion without significant shader work.

**D2 — Layer placement:**
- Fog environment definitions: `packages/shared-contracts/src/gameplay/fog-environments.ts` (shared, authored data)
- Fog environment system: `client/src/2-systems/render/FogEnvironmentSystem.ts` (2-systems, applies named fog environments to scene.fog)
- Fog object system: `client/src/2-systems/render/FogObjectSystem.ts` (2-systems, ID-based localized fog patches using three.js Fog or sprites)
- Content: `packages/shared-contracts/src/gameplay/fog-environment-content.ts` (authored fog environment table)

**D3 — Authority:** Fog environments are authored content (not gameplay state); client applies them based on player zone. No server authority needed.

**D4 — Disposal:** FogEnvironmentSystem and FogObjectSystem register disposers (scene.fog changes, object cleanup). Matches doctrine disposal rule.

**D5 — No C code is copied.** Silent Hill 3's C source is a *design reference* for behavior, not source to port.

---

## 4. Gap analysis: Silent Hill 3 vs our engine

| SH3 fog feature | Our equivalent | Gap | Action |
|---|---|---|---|
| Fog environment struct (part size, escape range, max distance, wind, color, alpha) | FOG_DEFAULTS + resolveFogAtmosphere() | No named per-zone environments; single global fog | Add FogEnvironmentSystem with named environments |
| Fog objects (ID-based, center + size, lifecycle) | None | No localized fog patches | Add FogObjectSystem with three.js Fog sprites or localized FogExp2 |
| Fog walls (collision boxes) | None | No geometry-based fog occlusion | Skip (PS2-specific; would need shader work) |
| Wind-driven particle fog | None (static FogExp2) | No particle movement | Reference only; consider sprite-based animated fog later |
| Double-pass fog (ground layer) | None | Single fog layer | Add optional ground-hugging fog layer via sprite/plane |
| Light-under fog (fog brighter near light) | None | Uniform fog | Reference only; shader work needed |

---

## 5. Phase structure

### Phase 1 — Fog environment definitions (shared contracts)

**Objective:** Add named fog environment definitions to shared contracts, modeled on SH3's `FOG_ENV_DATA`. Each environment has color, density, part size, escape range, floor Y, wind, alpha, double rate.

**Files to create:**
- `packages/shared-contracts/src/gameplay/fog-environments.ts` — `FogEnvironmentId`, `FogEnvironment`, `FogEnvironmentTable`
- `packages/shared-contracts/src/gameplay/fog-environments.test.ts` — environment lookup, validation (density >= 0, color finite), default fallback

**API surface:**
```ts
export type FogEnvironmentId = string;
export interface FogEnvironment {
  id: FogEnvironmentId;
  color: number;
  density: number;
  partSize: number;
  escapeRange: number;
  floorY: number;
  windDef: number;
  alpha: number;
  doubleRate: number;
  groundHugging: boolean; // optional second fog layer near floor
}
export interface FogEnvironmentTable {
  [id: string]: FogEnvironment;
}
export function getFogEnvironment(table: FogEnvironmentTable, id: FogEnvironmentId): FogEnvironment | null;
export function getFogEnvironmentOrDefault(table: FogEnvironmentTable, id: FogEnvironmentId): FogEnvironment;
```

**Tests:** `test/shared/fog-environments.*.test.ts`

### Phase 2 — Fog Environment System (client)

**Objective:** Apply named fog environments to `scene.fog` based on player zone, modeled on SH3's `fogSetEnvironment()`. Smooth transitions between environments (lerp color/density over time).

**Files to create:**
- `client/src/2-systems/render/FogEnvironmentSystem.ts` — environment application, zone-based activation, smooth transitions
- `client/src/2-systems/render/FogEnvironmentSystem.test.ts` — environment applies to scene.fog, transition lerps, unknown environment falls back to default

**API surface:**
```ts
export class FogEnvironmentSystem {
  setEnvironment(id: FogEnvironmentId | null): void; // null = clear to default
  setZone(zoneId: string): void; // looks up zone -> environment mapping
  update(dt: number): void; // smooth transition lerp
  getCurrent(): FogEnvironment | null;
  dispose(): void;
}
```

**Tests:** `test/client/render/FogEnvironmentSystem.*.test.ts`

### Phase 3 — Fog Objects (localized patches)

**Objective:** Add ID-based localized fog patches, modeled on SH3's `fogSetObj()`/`fogEraseObj()`. Each fog object has a center position, size, and optional color override; rendered as a localized fog influence.

**Files to create:**
- `client/src/2-systems/render/FogObjectSystem.ts` — fog object registry, add/move/erase, three.js sprite or localized fog application
- `client/src/2-systems/render/FogObjectSystem.test.ts` — add/move/erase lifecycle, ID lookup, disposal

**API surface:**
```ts
export interface FogObject {
  id: string;
  position: {x:number,y:number,z:number};
  size: number;
  color?: number;
  alpha?: number;
}
export class FogObjectSystem {
  add(obj: FogObject): boolean;
  move(id: string, position: {x:number,y:number,z:number}): void;
  erase(id: string): void;
  get(id: string): FogObject | null;
  dispose(): void;
}
```

**Tests:** `test/client/render/FogObjectSystem.*.test.ts`

### Phase 4 — Ground-hugging fog layer

**Objective:** Add an optional second fog layer that hugs the ground, modeled on SH3's double-pass fog. Rendered as a low plane or sprite grid near `floorY`.

**Files to create:**
- `client/src/2-systems/render/GroundFogLayer.ts` — ground fog plane/sprite, tied to FogEnvironmentSystem's `groundHugging` flag
- `client/src/2-systems/render/GroundFogLayer.test.ts` — ground fog appears when environment has groundHugging, disposed correctly

**API surface:**
```ts
export class GroundFogLayer {
  setEnvironment(env: FogEnvironment | null): void;
  update(dt: number): void;
  dispose(): void;
}
```

**Tests:** `test/client/render/GroundFogLayer.*.test.ts`

---

## 6. Doctrine guardrails mapped

| Doctrine shape | Phase | Guard |
|---|---|---|
| Disposal one level deeper | 2, 3, 4 | FogEnvironmentSystem, FogObjectSystem, GroundFogLayer all register disposers; `dispose()` removes scene.fog changes, objects, meshes |
| Control that reads nothing is a field that lies | 1 | Every fog environment field has a consumer (color/density applied to scene.fog, partSize/escapeRange for fog objects); orphan fields deleted |
| Two builders of one mapping | 1, 3 | Fog environment table and FogObjectSystem both reference the same environment IDs; no duplicate fog definition |
| `type-discriminating-catch-all-else` | 1 | Unknown fog environment ID returns null + log, not silently mapped to default |

---

## 7. Failure modes and mitigations

| Failure mode | Phase | Mitigation |
|---|---|---|
| Unknown fog environment silently uses default | 1 | `getFogEnvironmentOrDefault` logs a warning; `getFogEnvironment` returns null for unknown |
| Fog transition snaps instead of lerping | 2 | `update(dt)` lerps color/density over `transitionSeconds` |
| Fog object ID collision (duplicate add) | 3 | `add()` returns false if ID already exists; caller must `erase()` first |
| scene.fog overwritten by another system | 2 | FogEnvironmentSystem owns scene.fog while active; other systems (MinigameStage, WorldEnvironmentService) save/restore on teardown |
| Memory leak from fog objects | 3 | `erase()` removes from map and three.js scene; `dispose()` clears all |

---

## 8. Integration with existing fog systems

- **WorldEnvironmentService:** FogEnvironmentSystem defers to it when in editor mode (same `isEditorAtmosphereOwner()` gate). In play mode, FogEnvironmentSystem owns `scene.fog`.
- **AtmosphericSkyCoordinator:** FogEnvironmentSystem's color/density can be overlaid on top of the day/night cycle, or replace it when a named environment is active (zone fog overrides time-of-day fog).
- **MinigameStage:** Already saves/restores `scene.fog`; no change needed — FogEnvironmentSystem changes are captured by the save/restore.
- **fogDefaults.ts:** `resolveFogAtmosphere()` is reused for validation; FogEnvironment values are passed through it before applying to scene.fog.

---

## 9. Open questions

**Q1 — Fog object rendering:** Should localized fog objects be rendered as three.js `Fog` instances (affecting the whole scene), or as sprite planes positioned at the object center? **Recommendation: sprite planes** — `Fog` affects the entire scene uniformly; sprites give localized patches.

**Q2 — Zone-to-environment mapping:** Should zones map to fog environments via a shared-contracts table (`zoneId -> FogEnvironmentId`), or via runtime registration? **Recommendation: shared-contracts table** — authored data, deterministic, server+client can both read it.

**Q3 — Transition interpolation:** Should fog environment transitions be time-based (seconds) or frame-based? **Recommendation: time-based** — deterministic, frame-rate independent.

**Q4 — Ground fog geometry:** Should ground-hugging fog be a plane at `floorY`, or a grid of sprites? **Recommendation: plane** — simpler, covers the zone uniformly.

**Q5 — Plan file location:** Keep at `.kilo/plans/1793658605190-fog-memory-of-alessa-plan.md`? **Recommendation: yes.**

---

## 10. Acceptance criteria (plan is implementation-ready when)

- [ ] Q1–Q5 answered by user
- [ ] Plan file written (this document)
- [ ] `plan_exit` called with the plan path

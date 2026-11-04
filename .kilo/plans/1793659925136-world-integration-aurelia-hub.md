wso # World Structure Plan — Aurelia Overworld, Acts, Metroidvania Gating, and Benilla-Style Immersion

## Context

The Aurelia Frontier has 23 zones across ~6 km², waypoint teleport, zone discovery by walking, quest chains, a fullscreen world map (M key), chunk streaming (TitanStreamingSystem), and a TimeOfDaySystem. But zones are flat — no region grouping, no act progression, no gating between areas, spawn at map center, no zone-based audio, no day/night lighting integration, and no smooth zone transitions. This plan adds a **world structure layer** on top of existing systems, plus benilla-inspired immersion (zone audio, day/night, transitions, flight paths).

## Goal

A player entering Aurelia spawns at the eastern edge, walks through Act 1 to reach the central hub (crownspire), then branches to other acts by satisfying layered gates (level + quest + item + ability). The world map shows discovered regions, walked connections, and locked gates. Zone music and ambience change on region entry. Day/night cycle affects lighting. Smooth transitions blend at zone boundaries. Flight paths connect discovered waypoints with travel time. All gating is server-authoritative.

## Key Design Decisions

1. **Acts on the same map, separated by distance** — not separate maps. Player walks between them.
2. **Four gate types, each with a distinct job:**
   - Level gate — MMO-natural progression
   - Quest gate — narrative progression
   - Item gate — exploration gating (metroidvania obstacle)
   - Ability gate — metroidvania skill gating
3. **Gates are composite (AND)** — a connection can require level 5 AND quest `quest_act1_boss` AND item `item_mountain_pass`.
4. **Spawn at eastern edge** — sunwell-meadow (178, 128), not center. Player walks west through Act 1.
5. **Placeholder content** — all act/region/quest/item/ability IDs are "blanko" placeholders. Story crafted later.
6. **Build on existing systems** — regions group existing zones; discovery reuses `AureliaZoneRegistry.discoverNear`; world map extends existing `AureliaWorldMapOverlay`; streaming reuses `TitanStreamingSystem`; time-of-day reuses `TimeOfDaySystem`.
7. **Server-authoritative** — all gating validated server-side. Client shows hints, server enforces.
8. **Zone-based audio** — each region has a music track and ambient sound. Crossfade on region transition (benilla pattern).
9. **Day/night cycle** — `TimeOfDaySystem` drives sun position, ambient light, fog color per zone (benilla pattern).
10. **Smooth zone transitions** — when player crosses a zone boundary, blend terrain colors, fog, and music over 2-3 seconds (benilla pattern).
11. **Flight paths** — waypoints become taxi nodes. Discovered waypoints can be flown to with travel time and cost.

## Existing Systems We Build On

| System | What it does | How we extend it |
|--------|-------------|------------------|
| `AureliaZoneRegistry` | Zone discovery by walking, alive counts | Add region discovery: when a zone is discovered, check if its region is now discovered |
| `AureliaWorldMapOverlay` | Fullscreen map (M key), baked terrain, markers | Add region polygons, connection lines, gate icons, fog of war, zone audio indicators |
| `AureliaMapProjection` | World-XZ → canvas-pixel projection | Reuse for region/connection rendering |
| `FrontierQuestRuntime` | Quest accept/claim/visit/gather/reach-zone | Add act completion tracking, gate unlock triggers on quest complete |
| `SpawnSystem` | Spawn points, params, player anchor | Relocate default spawn, add region-aware spawn selection |
| `WaypointDiscoveryState` | Per-player discovered waypoints | Follow same `Map<playerId, Set<...>>` pattern for regions/connections/acts |
| `GameSession` (server) | Quest handlers, waypoint handlers | Add region/connection/act/gate handlers, audio zone sync |
| `TitanStreamingSystem` | Chunk/cell streaming | Ensure streaming covers full world extent (currently 10 km) |
| `TimeOfDaySystem` | Server-side time tracking | Wire to client lighting, fog, and sky color |
| `AURELIA_ROADS` | Road network data | Use for zone transition blending (roads = smooth paths) |

## Spatial Layout (existing 23 zones grouped into 4 acts)

```
                    Act 3: Northern Reach (levels 4-10)
                    southdown-cross, harvest-folds,
                    wayfarers-fold, sunward-abbey,
                    downs-vigil
                          |
                          | north gate: level 4 + quest_act1_boss
                          |
Act 4: Western March  —  Act 1: The Lowlands  —  Act 2: Mountain Pass
(west-march, cliff-road,  (sunwell, willowmere, (stonecrag-verge, windfold-pass,
 tide-wrack, grey-harbour)  greenford, old-road,  stonecrag-spine, high-kirk)
 levels 10-16              crownspire, emberfall,  levels 5-15
                           ash-wastes, riverwatch,
                           saltgate, verdant-hollow)
                           levels 1-12
                          |
                          | south gate: level 5 + quest_act1_boss
                          |
                    (mountain pass corridor)
```

**Spawn:** sunwell-meadow (178, 128) — eastern edge of Act 1. Player walks west through Act 1 to crownspire (hub at 0, 96), then branches.

**Act connections (with layered gates):**

| Connection | From → To | ~Distance | Gate |
|------------|-----------|-----------|------|
| conn-act1-to-act2 | central-lowlands → stonecrag | 1800m | level 5 + quest `quest_act1_boss` |
| conn-act1-to-act3 | central-lowlands → southdown | 800m | level 4 + quest `quest_act1_boss` |
| conn-act1-to-act4 | central-lowlands → west-march | 800m | level 10 + quest `quest_act2_or_act3` |
| conn-act2-to-act4 | stonecrag → west-march | 1800m | level 12 + item `item_mountain_pass` |
| conn-act3-to-act4 | southdown → west-march | 1800m | level 12 + item `item_abbey_seal` |
| conn-act1-verdant | central-lowlands → verdant-grove | 200m | item `item_verdant_key` |
| conn-act2-highkirk | stonecrag → high-kirk | 1500m | ability `ability_climb` |
| conn-act4-greyharbour | west-march → grey-harbour | 1600m | quest `quest_harbour_access` |

---

## Phase 1: World Region & Act Data Model (shared-contracts)

**New file:** `packages/shared-contracts/src/world/world-regions.ts`

### Types

```typescript
export type GateType = 'level' | 'item' | 'ability' | 'quest';

export interface GateRequirement {
  readonly type: GateType;
  readonly level?: number;
  readonly itemId?: string;
  readonly abilityId?: string;
  readonly questId?: string;
  readonly questState?: 'accepted' | 'ready' | 'completed';
}

export interface CompositeGate {
  readonly gates: readonly GateRequirement[];  // AND of all gates
}

export interface WorldRegion {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly actId: string;
  readonly zoneIds: readonly string[];
  readonly center: { readonly x: number; readonly z: number };
  readonly radius: number;
  readonly discoveryRadius: number;
  readonly levelRange: readonly [number, number];
  readonly musicTrack: string;        // audio file key for region music
  readonly ambientSound: string;      // audio file key for ambient sound
  readonly fogColor: string;          // hex color for region fog
  readonly skyColor: string;          // hex color for region sky
}

export interface WorldAct {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly order: number;
  readonly levelRange: readonly [number, number];
  readonly entryGate: CompositeGate | null;
  readonly regionIds: readonly string[];
  readonly bossZoneId?: string;
  readonly musicTrack: string;       // act-level music (overrides region when in act hub)
}

export interface RegionConnection {
  readonly id: string;
  readonly fromRegionId: string;
  readonly toRegionId: string;
  readonly distance: number;
  readonly gate: CompositeGate | null;
  readonly pathType: 'road' | 'wilderness' | 'dungeon' | 'portal';
  readonly bidirectional: boolean;
  readonly transitionDurationMs: number;  // smooth transition time (benilla-style)
}

export interface WorldRegionTable {
  readonly regions: readonly WorldRegion[];
  readonly acts: readonly WorldAct[];
  readonly connections: readonly RegionConnection[];
}
```

### Authored Tables (placeholder content)

**4 Acts, 8 Regions, 8 Connections** (as listed in spatial layout above).

Each region gets placeholder `musicTrack` and `ambientSound` keys (e.g., `'music_lowlands'`, `'ambient_wind'`). Fog and sky colors per biome.

**Export from shared-contracts `index.ts`.**

---

## Phase 2: World Map State (shared-contracts)

**New file:** `packages/shared-contracts/src/world/world-map-state.ts`

Follows `WaypointDiscoveryState` pattern.

```typescript
export interface WorldMapState {
  readonly discoveredRegions: ReadonlySet<string>;
  readonly walkedConnections: ReadonlySet<string>;
  readonly completedActs: ReadonlySet<string>;
  readonly unlockedGates: ReadonlySet<string>;
}

export type WorldMapLedger = Map<string, WorldMapState>;

export function createWorldMapState(): WorldMapState;
export function discoverRegion(state, regionId): WorldMapState;
export function walkConnection(state, connectionId): WorldMapState;
export function completeAct(state, actId): WorldMapState;
export function unlockGate(state, gateId): WorldMapState;
export function hasDiscoveredRegion(state, regionId): boolean;
export function hasWalkedConnection(state, connectionId): boolean;
export function isActCompleted(state, actId): boolean;
export function isGateUnlocked(state, gateId): boolean;
export function getDiscoveredRegionIds(state): readonly string[];
```

**Persistence:** Add `worldMap` handler in `systemRegistration.ts`.

---

## Phase 3: World Progression State (shared-contracts)

**New file:** `packages/shared-contracts/src/world/world-progression.ts`

```typescript
export interface WorldProgressionState {
  readonly currentActId: string;
  readonly highestActCompleted: number;
  readonly unlockedAbilities: ReadonlySet<string>;
  readonly completedQuests: ReadonlySet<string>;
  readonly collectedItems: ReadonlySet<string>;
  readonly playerLevel: number;
}

export type WorldProgressionLedger = Map<string, WorldProgressionState>;

export function createWorldProgressionState(): WorldProgressionState;
export function unlockAbility(state, abilityId): WorldProgressionState;
export function completeQuest(state, questId): WorldProgressionState;
export function collectItem(state, itemId): WorldProgressionState;
export function setPlayerLevel(state, level): WorldProgressionState;
export function checkGate(state, gate: GateRequirement): boolean;
export function checkCompositeGate(state, gate: CompositeGate): boolean;
```

Gate checking: level, item, ability, quest, composite (AND).

---

## Phase 4: Zone-Based Audio (shared-contracts + client)

**New file:** `packages/shared-contracts/src/world/zone-audio.ts`

```typescript
export interface ZoneAudioProfile {
  readonly regionId: string;
  readonly musicTrack: string;      // audio file key
  readonly ambientSound: string;    // ambient loop key
  readonly musicVolume: number;     // 0-1
  readonly ambientVolume: number;   // 0-1
  readonly crossfadeMs: number;     // transition duration
}

export const ZONE_AUDIO_PROFILES: readonly ZoneAudioProfile[];

export function getAudioProfile(regionId: string): ZoneAudioProfile | null;
```

**Client integration:** In `AureliaFrontierRuntimeDirector`, when region changes:
1. Look up `ZoneAudioProfile` for new region
2. Crossfade music: fade out current track, fade in new track over `crossfadeMs`
3. Crossfade ambient: same pattern
4. Reuse existing audio system (check `client/src/2-systems/audio/` or `client/src/2-systems/render/` for audio manager)

---

## Phase 5: Day/Night Cycle Integration (shared-contracts + client + server)

**Extend:** `TimeOfDaySystem` (server) → broadcast time to clients → client adjusts lighting.

### Server-side
- `TimeOfDaySystem` already tracks time. Add broadcast: every N seconds, send `TIME_OF_DAY` message with `{ hour, minute, sunAngle, moonPhase }`.
- Add to `GameSession` tick: if time changed significantly, broadcast.

### Client-side
- In `AureliaFrontierRuntimeDirector` or a new `DayNightController`:
  - Receive `TIME_OF_DAY` message
  - Adjust sun light position/intensity based on `sunAngle`
  - Adjust ambient light color based on time (warm at dawn/dusk, cool at night)
  - Adjust fog color based on time (darker at night, lighter at day)
  - Adjust sky color (sunset gradient at dusk)
- Reuse existing lighting system (`LightingSystem`, `VisualStyle`)

### Shared-contracts
- Add `TimeOfDayState` type and `getTimeOfDayLighting(hour)` helper that returns `{ sunIntensity, ambientColor, fogColor, skyColor }` for a given hour.

---

## Phase 6: Smooth Zone Transitions (client)

When player crosses a zone boundary:
1. Detect zone change (already done by `AureliaZoneRegistry`)
2. Start transition timer (2-3 seconds)
3. During transition:
   - Blend terrain colors (lerp between zone biomes)
   - Blend fog color (lerp between region fog colors)
   - Blend music (crossfade already in Phase 4)
   - Blend sky color
4. After transition: fully in new zone

**Implementation:** In `AureliaFrontierRuntimeDirector.updateZoneDiscovery()` or a new `ZoneTransitionController`:
- Track `currentZone` and `transitionProgress` (0-1)
- When zone changes: set `transitioning = true`, `transitionProgress = 0`, `fromZone = oldZone`, `toZone = newZone`
- Each frame: `transitionProgress += dt / transitionDuration`; when >= 1, set `transitioning = false`
- Apply lerp: `fogColor = lerp(fromZone.fogColor, toZone.fogColor, transitionProgress)`

**Reuse:** `AureliaMapProjection` already handles zone boundaries. `AureliaMapRenderer` already draws zone markers.

---

## Phase 7: Flight Paths / Taxi System (shared-contracts + server + client)

**New file:** `packages/shared-contracts/src/world/flight-paths.ts`

```typescript
export interface FlightPath {
  readonly id: string;
  readonly fromWaypointId: string;
  readonly toWaypointId: string;
  readonly distance: number;        // meters (for travel time calc)
  readonly travelTimeMs: number;    // calculated from distance + speed
  readonly cost: number;            // gold cost
  readonly requiresDiscovery: boolean;  // must have discovered both endpoints
}

export interface FlightPathTable {
  readonly paths: readonly FlightPath[];
}

export function getFlightPath(from: string, to: string): FlightPath | null;
export function getAvailableFlights(discoveredWaypoints: readonly string[]): readonly FlightPath[];
export function calculateTravelTime(distance: number, speedMps: number): number;
```

### Server-side
- Add `flightPath` table import
- Add `_handleFlightRequest(playerId, fromWaypointId, toWaypointId)`: validate both waypoints discovered, validate player at source waypoint, calculate travel time, schedule arrival, broadcast `FLIGHT_STARTED`
- Add `_handleFlightArrival(playerId)`: move player to destination, broadcast `FLIGHT_ARRIVED`

### Client-side
- In `WaypointUI`: add "Fly to..." button when at a discovered waypoint
- Show available flights (discovered waypoints only)
- Show travel time and cost
- During flight: disable movement, show flight animation (camera follows path), show progress bar

### Integration with existing waypoints
- `FRONTIER_WAYPOINTS` already has x, z coordinates
- Flight paths connect pairs of waypoints
- Travel time = distance / flight speed (e.g., 10 m/s)
- Cost = distance / 100 (gold per 100m)

---

## Phase 8: Server Integration (regions, acts, gates)

### 8a. Import tables
In `GameSession.ts` constructor, import `WORLD_REGIONS`, `WORLD_ACTS`, `WORLD_CONNECTIONS`, `ZONE_AUDIO_PROFILES`, `FLIGHT_PATHS` from `@shared/contracts`.

### 8b. Per-player state fields
```typescript
private readonly worldMapLedger: WorldMapLedger = new Map();
private readonly worldProgressionLedger: WorldProgressionLedger = new Map();
```

### 8c. Command handlers
Add to `GameplayCommand` union: `'region_discover'`, `'connection_walk'`, `'act_complete'`, `'gate_unlock'`, `'flight_request'`.

In `GameplayCommands.ts`, add case handlers for each.

In `GameSession.ts`, add handler methods:
- `_handleRegionDiscover(playerId, regionId)`
- `_handleConnectionWalk(playerId, connectionId)`
- `_handleActComplete(playerId, actId)`
- `_handleGateUnlock(playerId, gateId, gateType, gateData)`
- `_handleFlightRequest(playerId, fromWaypointId, toWaypointId)`

### 8d. Gate trigger hooks
- On player level up → check all connections from current region
- On quest complete → check all connections
- On item pickup → check all connections
- On ability unlock → check all connections

### 8e. MultiplayerClient
Add send methods: `sendRegionDiscover`, `sendConnectionWalk`, `sendActComplete`, `sendGateUnlock`, `sendFlightRequest`.

---

## Phase 9: Spawn Point Relocation

Move spawn from (0, 1, 0) to sunwell-meadow (178, 128) — eastern edge of Act 1.

**Files:**
1. `ClientWorldRuntimeCoordinatorSpawnHelpers.ts` — `registerArenaSpawnPoints` default position
2. `ClientWorldRuntimeCoordinator.ts` — spawn base position fallback
3. `GameSession.ts` — `spawn` position in `addPlayer`

---

## Phase 10: World Map UI Updates

Extend `AureliaWorldMapOverlay.ts` and `AureliaMapRenderer.ts`:

### New rendering
- Region boundaries: colored polygons (one color per act) for discovered regions
- Undiscovered regions: fog of war (darkened area, name shown greyed)
- Connections: lines between region centers (solid if walked, dashed if discovered but not walked, hidden if undiscovered)
- Gates: lock icon at connection midpoint if locked, open icon if unlocked
- Gate requirements: tooltip on hover
- Act labels: act name at region cluster center
- Current act indicator: highlight current act's regions
- Flight paths: dotted lines between waypoints (only when at a waypoint)
- Zone audio indicator: small speaker icon on region (shows music track name)

### New interaction
- Click on region: show region info (name, level range, zones, discovery status, music track)
- Click on gate: show gate requirements
- Click on connection: show distance and gate status
- Click on waypoint: show "Fly to..." button with available flights

---

## Phase 11: Client Integration

### ClientWorldRuntimeCoordinator
- Add `worldMapState` and `worldProgressionState` fields
- Add methods: `discoverRegion`, `walkConnection`, `completeAct`, `checkGate`, `unlockAbility`, `collectItem`, `requestFlight`
- Wire into zone discovery, quest completion, level up, item pickup, ability unlock

### AureliaFrontierRuntimeDirector
- Wire world map toggle (already on M key)
- Wire gate hints on approach
- Wire act completion detection
- Wire zone audio crossfade on region change
- Wire day/night lighting updates
- Wire zone transition blending
- Wire flight path UI in WaypointUI

---

## Phase 12: Persistence

### Character Store
- Add `worldMapState` and `worldProgressionState` to `CharacterRecord`
- Save on disconnect, load on join
- Default to empty state for new characters

### Save/Load Handlers
- Add `worldMap`, `worldProgression`, `zoneAudio` handlers in `systemRegistration.ts`

---

## Files to Create

| File | Layer | Purpose |
|------|-------|---------|
| `packages/shared-contracts/src/world/world-regions.ts` | shared | WorldRegion, WorldAct, RegionConnection types + tables |
| `packages/shared-contracts/src/world/world-map-state.ts` | shared | Per-player discovery state + helpers |
| `packages/shared-contracts/src/world/world-progression.ts` | shared | Per-player progression state + gate checking |
| `packages/shared-contracts/src/world/zone-audio.ts` | shared | ZoneAudioProfile types + table |
| `packages/shared-contracts/src/world/flight-paths.ts` | shared | FlightPath types + table + helpers |
| `packages/shared-contracts/src/world/time-of-day.ts` | shared | TimeOfDayState + lighting helper |
| `test/shared/world-regions.test.ts` | test | Region/act/connection table validation |
| `test/shared/world-map-state.test.ts` | test | Discovery state immutability + idempotency |
| `test/shared/world-progression.test.ts` | test | Gate checking for all 4 gate types + composite |
| `test/shared/zone-audio.test.ts` | test | Audio profile lookup + crossfade timing |
| `test/shared/flight-paths.test.ts` | test | Flight path lookup + travel time calc |

## Files to Modify

| File | Change |
|------|--------|
| `packages/shared-contracts/src/index.ts` | Export new modules |
| `server/src/gameplay/GameplayCommands.ts` | Add 5 new command types + cases + options |
| `server/src/core/GameSession.ts` | Add state fields, handlers, gate triggers, persistence, time-of-day broadcast |
| `client/src/3-network/network/MultiplayerClient.ts` | Add 5 new send methods |
| `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts` | Add state fields + methods + wiring |
| `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorSpawnHelpers.ts` | Relocate spawn point |
| `client/src/4-runtime/ui/AureliaWorldMapOverlay.ts` | Add region/connection/gate/flight rendering |
| `client/src/4-runtime/ui/AureliaMapRenderer.ts` | Add region polygon + connection line drawing |
| `client/src/4-runtime/ui/AureliaFrontierRuntimeDirector.ts` | Wire audio crossfade, day/night, transitions, gate hints |
| `client/src/4-runtime/ui/WaypointUI.ts` | Add flight path UI |
| `server/src/auth/character-store.ts` | Add persistence fields |
| `client/src/4-runtime/runtime/bootstrap/systemRegistration.ts` | Add save/load handlers |

## Validation Gate (after each phase)

- `npm run type-check` (server + client)
- `npm run validate:authority`
- `npm run validate:architecture`
- Phase-specific tests
- Doctrine validator (0 errors)

## Open Questions

1. **Boss defeat vs region discovery for act completion?** Recommendation: boss defeat for narrative acts, region discovery as fallback.
2. **One-way vs bidirectional gates?** Recommendation: one-way initially (forward progress), bidirectional after gate met (backtracking).
3. **Should undiscovered regions show their name or be fully hidden?** Recommendation: show name but greyed out.
4. **Flight path cost — gold or free?** Recommendation: gold cost (distance/100), so players have a reason to walk sometimes.
5. **Day/night cycle length — real-time or accelerated?** Recommendation: accelerated (1 game hour = 2 real minutes), so players see multiple cycles per session.
6. **Zone transition duration — fixed or distance-based?** Recommendation: fixed 2 seconds for all transitions (simpler, predictable).

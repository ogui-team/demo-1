# DriftBomb Mode: Class Selection Before Team Choice

## User Question
> "maybe the driftbomb mode needs the player to choose his class before chosing his team? no clue.."

## Analysis

Based on code review of `DriftBombMode.ts` and `DriftBombRoundManager.ts`, here's what I found:

### Current Team Assignment Logic

**In `DriftBombRoundManager.initializeMatch()`:**
```typescript
const mid = Math.ceil(playerIds.length / 2);
const attackerIds = playerIds.slice(0, mid);
const defenderIds = playerIds.slice(mid);
```

**In `DriftBombMode.onInit()`:**
```typescript
for (const player of players) {
  const team = this.roundManager.getTeam(player.id);
  if (team) {
    this.playerAssignments.set(player.id, {
      playerId: player.id,
      team,
      spawned: false,
    });
  }
}
```

**Problem:** Team assignment happens immediately based on player join order, without any class selection phase.

### Why Class Selection Might Be Needed

1. **Class Determines Role** - Different classes (Attacker/Defender) might have different equipment, abilities, or spawn points
2. **Player Preference** - Players should choose their preferred role rather than automatic assignment
3. **Balanced Teams** - Class choices can help balance teams (e.g., experienced players choose defender)
4. **UI/UX** - Proper class selection provides better player onboarding and understanding of the mode

### Proposed Solution: Class Selection Before Team Assignment

#### Step 1: Add Class Options Definition

```typescript
// In DriftBombMode.ts - add class definitions
export type DriftBombClass = 'attacker' | 'defender' | 'sniper' | 'support' | 'assault';

export interface PlayerClassInfo {
  playerId: string;
  class: DriftBombClass;
  chosenAt: number; // frame when chosen
}
```

#### Step 2: Add Class Selection State

```typescript
// In DriftBombMode class
private playerClassChoices = new Map<string, DriftBombClass>();
private awaitingClassSelection = false;
```

#### Step 3: Modify onInit to Wait for Class Selection

```typescript
protected onInit(ctx: GameModeContext): void {
  this.contextRef = ctx;
  ctx.broadcastEvent('match_start', { mode: this.name });

  const players = ctx.getPlayers();
  const playerIds = players.map((p) => p.id);
  this.playerClassChoices.clear();
  this.playerAssignments.clear();

  // Solo/offline Drift Bomb needs class selection before team choice
  if (playerIds.length <= 1) {
    this.awaitingClassSelection = true;
    this.lastPhase = 'idle';
    this.roundStartTime = Engine.time.now();
    debugDriftBombMode('[DriftBombMode] Waiting for player class selection before team assignment.');
    logEvent('drift_bomb', 'Awaiting class selection');
    return;
  }

  // All players have joined (more than 1), proceed with class selection
  this.awaitingClassSelection = false;
  this.roundManager.initializeMatch(playerIds);

  // Show class selection UI to all players
  this.broadcastClassSelectionUI();

  // Wait for players to choose classes before assigning teams
  // Team assignment will happen in onPlayerJoin or after all choices received
}
```

#### Step 4: Add Class Selection UI Broadcast

```typescript
private broadcastClassSelectionUI(): void {
  const classOptions: DriftBombClass[] = ['attacker', 'defender', 'sniper', 'support', 'assault'];
  
  ctx.broadcastEvent('class_selection_available', {
    mode: this.name,
    classOptions,
    currentChoices: Array.from(this.playerClassChoices.entries()),
  });
}
```

#### Step 5: Handle Class Choice from Players

```typescript
// Handle class choice from player
onClassChoice(ctx: GameModeContext, playerId: string, chosenClass: DriftBombClass): void {
  this.playerClassChoices.set(playerId, chosenClass);
  
  debugDriftBombMode(`[DriftBombMode] Player "${playerId}" chose class: ${chosenClass}`);
  logEvent('drift_bomb', `Player ${playerId} chose class ${chosenClass}`);
  
  // Check if all players have chosen classes
  const allChosen = Array.from(this.playerClassChoices.keys()).length >= 
    (ctx.getPlayers().length || 1);
  
  if (allChosen) {
    this.finalizeTeamAssignmentBasedOnClasses();
  }
  
  // Broadcast updated choices
  this.broadcastClassSelectionUI();
}

// Finalize teams based on class choices
private finalizeTeamAssignmentBasedOnClasses(): void {
  const players = this.contextRef?.getPlayers() || [];
  
  // Reset assignments
  this.playerAssignments.clear();
  
  // Assign teams based on class choice
  for (const player of players) {
    const chosenClass = this.playerClassChoices.get(player.id);
    const team = chosenClass === 'attacker' || chosenClass === 'sniper' ? 'attacker' : 'defender';
    
    this.playerAssignments.set(player.id, {
      playerId: player.id,
      team,
      spawned: false,
    });
    
    debugDriftBombMode(`[DriftBombMode] Player "${player.id}" assigned to ${team} class: ${chosenClass}`);
  }
  
  // Start the round
  this.roundManager.startNextRound();
  this.lastPhase = 'buy_phase';
  this.roundStartTime = Engine.time.now();
  
  debugDriftBombMode('[DriftBombMode] Team assignment complete - buy phase starting.');
  logEvent('drift_bomb', 'Team assignment complete, buy phase started');
}
```

#### Step 6: Handle Player Join During Class Selection

```typescript
onPlayerJoin(ctx: GameModeContext, playerId: string): void {
  if (this.awaitingClassSelection) {
    // Show class selection UI to new player
    this.showClassSelectionUI(playerId);
    return;
  }

  // Late join after class selection - assign to balanced team
  const attackerCount = Array.from(this.playerAssignments.values()).filter((e) => e.team === 'attacker').length;
  const defenderCount = Array.from(this.playerAssignments.values()).filter((e) => e.team === 'defender').length;
  const team = attackerCount <= defenderCount ? 'attacker' : 'defender';

  this.playerAssignments.set(playerId, {
    playerId,
    team,
    spawned: false,
  });

  // Spawn late-joined player
  ctx.spawnPlayer(playerId);

  debugDriftBombMode(`[DriftBombMode] Player "${playerId}" joined as ${team} (late join)`);
  logEvent('drift_bomb', 'Player joined (late)');
}
```

#### Step 7: Update Round Manager to Accept Class Info

```typescript
// In DriftBombRoundManager - add optional class info to initializeMatch
initializeMatch(playerIds: string[], playerClasses?: Map<string, DriftBombClass>): void {
  const mid = Math.ceil(playerIds.length / 2);
  const attackerIds = playerIds.slice(0, mid);
  const defenderIds = playerIds.slice(mid);

  this._state = this.createDefaultState();
  this._state.roundNumber = 1;

  // Apply class-based team assignments if provided
  if (playerClasses) {
    for (const pid of attackerIds) {
      if (playerClasses.has(pid) && playerClasses.get(pid) === 'defender') {
        // Player wants defender role, move to defender side
        this._state.defenders.add(pid);
        this._state.alivePlayers.set(pid, 'defender');
      } else {
        this._state.attackers.add(pid);
        this._state.alivePlayers.set(pid, 'attacker');
      }
    }
    for (const pid of defenderIds) {
      if (playerClasses.has(pid) && playerClasses.get(pid) === 'attacker') {
        // Player wants attacker role, move to attacker side
        this._state.attackers.add(pid);
        this._state.alivePlayers.set(pid, 'attacker');
      } else {
        this._state.defenders.add(pid);
        this._state.alivePlayers.set(pid, 'defender');
      }
    }
  } else {
    // Original automatic assignment
    for (const pid of attackerIds) {
      this._state.attackers.add(pid);
      this._state.alivePlayers.set(pid, 'attacker');
    }
    for (const pid of defenderIds) {
      this._state.defenders.add(pid);
      this._state.alivePlayers.set(pid, 'defender');
    }
  }

  // ... rest of initialization
}
```

### Implementation Checklist

- [ ] Add `DriftBombClass` type definition
- [ ] Add `PlayerClassInfo` interface
- [ ] Add `playerClassChoices` map to DriftBombMode
- [ ] Add `awaitingClassSelection` flag
- [ ] Modify `onInit()` to wait for class selection (when ≤1 player)
- [ ] Add `broadcastClassSelectionUI()` method
- [ ] Add `onClassChoice()` handler
- [ ] Add `finalizeTeamAssignmentBasedOnClasses()` method
- [ ] Modify `onPlayerJoin()` to handle class selection state
- [ ] Update `DriftBombRoundManager.initializeMatch()` to accept optional class info
- [ ] Add class selection UI components (frontend)
- [ ] Broadcast class selection events to clients
- [ ] Test with single player (should wait for class choice)
- [ ] Test with multiple players (should allow class choice before team assignment)
- [ ] Test debug URL with class selection flow

### Debug URL Integration

The existing debug URL can be enhanced with class selection:

```
http://localhost:3000/?autostart=driftbomb_debug&driftBombDebug=1&driftBombAutoTeam=attacker&driftBombClass=sniper&physicsBackend=rapier&seed=driftbomb-debug-seed-001
```

**New parameter:**
- `driftBombClass=<class>` - Auto-select class for debug mode
- Values: `attacker`, `defender`, `sniper`, `support`, `assault`

### Alternative: Keep Automatic Assignment

If class selection is not desired, the current automatic team assignment works fine:

```typescript
// Current behavior - no class selection needed
if (playerIds.length <= 1) {
  this.roundManager.initializeMatch([]);
  this.awaitingLocalSetup = true;
  this.lastPhase = 'idle';
  return;
}

this.awaitingLocalSetup = false;
this.roundManager.initializeMatch(playerIds);

// Assign teams 50/50 automatically
for (const player of players) {
  const team = this.roundManager.getTeam(player.id);
  if (team) {
    this.playerAssignments.set(player.id, {
      playerId: player.id,
      team,
      spawned: false,
    });
  }
}
```

### Recommendation

**Implement class selection before team assignment** because:

1. **Better UX** - Players understand their role before spawning
2. **Flexibility** - Players can choose attacker or defender based on preference
3. **Balance** - Can help balance teams based on player skill/experience
4. **Mode Completeness** - DriftBomb is a team-based mode; class choice fits the theme
5. **Debuggability** - Makes it clearer why teams are assigned a certain way

However, if the goal is quick prototyping or the mode is meant to be casual without role selection, the current automatic assignment is acceptable.

## Next Steps

1. Decide if class selection is required for your use case
2. If yes, implement the class selection flow as described above
3. If no, the current automatic team assignment is sufficient
4. Test the driftbomb debug URL to verify the flow works
5. Check `tsc-editor-errors.txt` for any TypeScript errors after changes
6. Run `npm run build` to ensure module resolution works correctly
# Editor Tools & Room Creation Guide

## Overview

The editor provides three main tools for level design:
1. **SELECT** - Select and manipulate existing entities
2. **PAINT** - Brush-based prefab placement
3. **WHITEBOX** - Quick collision volume/room prototyping
4. **WALL DRAFTING** (special mode) - Draw room walls and create floor geometry

---

## Paint Tool

### Purpose
The **Paint** tool allows you to quickly place prefabs by clicking and dragging across the terrain, like painting with a brush.

### How to Use

1. **Activate**: Click the "Pencil" button in the toolbar or press `P` to toggle
2. **Configure** (Inspector Panel):
   - Select a prefab from the Prefab Palette
   - Adjust **Spacing** (distance between placements)
   - Set **Random Rotation** (0-360°)
   - Set **Scale Range** (min/max multipliers)

3. **Paint**: Click and drag on the ground to place prefabs
   - Prefabs are placed every N units based on spacing setting
   - Each prefab gets random rotation (if enabled)
   - Each prefab gets random scale (within range)

### Configuration Events

Emitted via GameBus as `EDITOR_PAINTER_CONFIG_CHANGED`:
```typescript
{
  selectedPrefabId: string;
  spacing: number;        // e.g., 1.5
  randomRotation: number; // 0-360 degrees
  randomScaleMin: number; // 0.8
  randomScaleMax: number; // 1.2
}
```

### Advanced
- **Min Paint Interval**: ~50ms (prevents spam placement)
- **Active Prefab Stored**: Remembers your selection between paint strokes
- **Works in Editor Mode Only**: Not available in play mode

---

## Whitebox Volume Tool

### Purpose
The **Whitebox Volume** tool is the editor's fast-prototyping volume generator for both physical and gameplay systems. It is designed to help designers create and iterate on block-out geometry, walkable surfaces, hazard regions, and event-trigger areas without requiring final art or mesh placement.

### What it supports
- **Physical placeholder geometry** for blocking and navigation
- **Walkable surfaces** for rapid level flow validation
- **Trigger volumes** for game events, spawns, and AI behaviors
- **Hazard/kill zones** that can drive gameplay response or damage effects
- **Terrain proxy volumes** when you want a quick volume-based terrain placeholder

### How it works
1. **Activate**: Click the "Whitebox" button in the toolbar or press `W`
2. **Draw**: Click and drag on the ground plane to define the box footprint and width/depth
3. **Preview**: A semi-transparent green preview volume shows the current shape while dragging
4. **Create**: Release the pointer to instantiate the volume with the selected behavior

### Default behavior
- The tool uses a default height of **3.0 units** unless adjusted
- The drag preview is intentionally low-detail and transparent so designers can see through it
- Minimum footprint dimensions are enforced to prevent invalid volumes

### Outcome
The created whitebox entity may include:
- a render component for editor visualization
- a collision component for physical blocking or walkable volume behavior
- a trigger component for event detection and hit callbacks
- metadata for gameplay classification such as `killZone`, `eventTrigger`, or `walkablePlatform`

### Recommended editor flow
- Use **Whitebox Volume** for rapid layout and gameplay prototyping
- Reserve the **Terrain Pen** tool for refining actual ground geometry and heightfields
- Use a **volume type selector** in the inspector or toolbar so the same draw gesture can produce:
  - solid geometry / walkable block
  - trigger volume / event region
  - kill zone / hazard region
  - soft terrain placeholder

### Practical use cases
- **Block out movement flow** with rapid walkable platforms and ramps
- **Create gameplay volumes** such as spawn regions, safety zones, and scripted trigger areas
- **Mark hazard space** like lava pits, death boxes, or out-of-bounds volumes
- **Prototype terrain** quickly by drawing volume placeholders before committing to detailed terrain sculpting

---

## Wall Drafting Tool

### Purpose
The **Wall Drafting Tool** is a specialized mode for:
- Drawing room outlines and walls
- Generating floor geometry automatically
- Creating hierarchical room structures with walls, floors, and biome metadata
- Assigning different biomes (Forest, Cave, Temple, etc.) to rooms

### Workflow

#### Step 1: Enter Drafting Mode
- Click "Draw Walls" button in toolbar
- Camera switches to orthographic top-down view
- Grid is visible for snapping
- Color changes to green for visual feedback

#### Step 2: Draw Room Outline
1. **Click** on ground to start first wall segment
2. **Click** to place each corner vertex
3. **Right-click** or press `Escape` to undo last segment
4. **Close the loop**: Click near the first vertex to close the room

#### Step 3: Select Biome (NEW)
Before committing, select which biome this room will use:
- **Default**: Neutral stone environment
- **Forest**: Green aesthetic, tree/bush prefabs, forest sounds
- **Cave**: Dark appearance, crystals/fungi, cave ambiance
- **Ruins**: Brown architectural remains, collapsed structures
- **Temple**: Gold ornate, altars and ceremonial items
- **Void**: Purple cosmic, otherworldly decorations

Use the Biome Selector dropdown (appears in editor UI when in drafting mode).

#### Step 4: Create Room
- Click **"Create Room"** button
- Walls are created as `EditorObject_Wall` entities
- Floor is created as `EditorObject_Floor` entity
- **All entities are grouped under a parent Room entity in the scene hierarchy**
- Biome is assigned to the room metadata

#### Step 5: Build World (Optional)
- Click **"Build World"** to serialize room for play/save/export
- This creates the world buffer for gameplay

### Clear/Cancel
- **Clear Draft** button: Deletes all drawn walls (without creating entities)
- **Escape key**: Cancel current segment
- **C key**: Clear all drafting

### Hierarchy Structure

After creating a room, the scene hierarchy looks like:

```
EditorObject_Room (Parent - contains biome metadata)
├── EditorObject_Wall (Wall 1)
├── EditorObject_Wall (Wall 2)
├── EditorObject_Wall (Wall 3)
├── EditorObject_Floor (Floor - contains area info)
└── [Future] Decoration entities
```

This grouping allows:
- Selecting entire room as a unit
- Moving/rotating all room parts together
- Easier organization and management
- Persistence of room structure on save/load

---

## Setting a Biome for a Room

### Method 1: During Room Creation (RECOMMENDED)

1. Open the Biome Selector UI (visible in editor when wall drafting is active)
2. Choose biome from dropdown:
   - Displays biome name and description
   - Shows number of available asset prefabs
   - Lists ambient sound (if any)
3. Draw and close your room outline
4. Click "Create Room" → room is created with selected biome

### Method 2: Post-Creation (Via RoomGroupingSystem)

```typescript
const roomGroupingSystem = new RoomGroupingSystem(sceneGraph);
const biomeSystem = new BiomeSystem();

// After room is created, reassign biome:
roomGroupingSystem.setRoomBiome(roomId, 'forest');
biomeSystem.assignBiomeToRoom(roomId, 'forest');
```

### Biome Details

Each biome includes:

| Biome | Colors | Assets | Sound | Atmosphere |
|-------|--------|--------|-------|-----------|
| **Forest** | Green (#4a5d2f walls) | trees, bushes, logs, mushrooms | `forest_ambient` | Fog, natural lighting |
| **Cave** | Dark (#4d4d4d walls) | stalactites, crystals, fungi, moss | `cave_drip` | Heavy fog, dim light |
| **Ruins** | Brown (#a0826d walls) | pillars, urns, scattered stones | `wind_ruins` | Clear, warm light |
| **Temple** | Gold (#b8a589 walls) | pillars, altars, candles, tapestry | `temple_echo` | Bright, mystical |
| **Void** | Purple (#1a1a3a walls) | orbs, tendrils, particles, gates | `void_hum` | Dark fog, cosmic light |
| **Default** | Gray (#8fac8f walls) | — | — | Normal |

### Querying Biome Info

```typescript
const biomeSystem = new BiomeSystem();

// Get color theme
const theme = biomeSystem.getColorTheme('forest');
// { floorColor: 0x4a5d2f, wallColor: 0x6b8c4d, ... }

// Get assets for biome
const assets = biomeSystem.getAssetsForBiome('forest');
// ['tree_small', 'bush_dense', 'mushroom_cluster', 'fallen_log']

// Get atmospheric properties
const atmosphere = biomeSystem.getAtmosphere('cave');
// { fogColor: 0x2a2a2a, fogDistance: 50, ambientSound: 'cave_drip' }
```

---

## Key Differences Between Tools

| Feature | Paint | Whitebox | Wall Drafting |
|---------|-------|----------|--------------|
| **Purpose** | Place prefabs | Create triggers | Draw rooms |
| **Input** | Click-drag brush | Drag box | Click points |
| **Output** | Multiple prefabs | Single volume | Walls + floor + hierarchy |
| **Biome Support** | No | No | Yes (full) |
| **Grouping** | Individual | Individual | Hierarchical |
| **Use Case** | Decoration | Prototyping | Level design |

---

## Scene Hierarchy Management

### Root: EditorObject_Room
Each room created has this structure:

```typescript
{
  id: "room_forest_1",
  type: "EditorObject_Room",
  metadata: {
    biome: "forest",
    label: "Forest Room 1",
    wallCount: 4,
    hasFloor: true
  },
  children: [
    "wall_1", "wall_2", "wall_3", "wall_4", "floor_1"
  ]
}
```

### Benefits of Hierarchy

1. **Organization**: Related entities grouped logically
2. **Selection**: Select entire room as one unit
3. **Transform**: Move/rotate room together
4. **Deletion**: Delete parent = delete whole room
5. **Persistence**: Hierarchy saved with map
6. **Editor UI**: Scene hierarchy panel shows organized structure

### Accessing Room Contents

```typescript
const roomGroupingSystem = new RoomGroupingSystem(sceneGraph);

// Get all entities in a room
const contents = roomGroupingSystem.getRoomContents(roomId);
// ['wall_1', 'wall_2', 'wall_3', 'floor_1']

// Get room metadata
const metadata = roomGroupingSystem.getRoomMetadata(roomId);
// { roomId, biome: 'forest', wallIds: [...], floorId, ... }

// List all rooms
const allRooms = roomGroupingSystem.getAllRooms();
```

---

## Workflow Example: Create a Forest Room

1. **Activate Wall Drafting**: Click "Draw Walls"
2. **Select Biome**: Choose "Forest" from dropdown
   - See green color scheme preview
   - See "Tree, bush, logs, mushroom" assets
3. **Draw Shape**: Click 4 corners to make a square room
4. **Close Loop**: Click near first point to complete
5. **Create Room**: Click "Create Room" button
   - Walls created with green-tinted render
   - Floor created at center
   - Room grouped under parent hierarchy
   - Biome assigned to forest
6. **Build World**: Click "Build World" to finalize
7. **Edit Later**: Select room in hierarchy, modify walls/floor as needed

---

## Persistence & Save/Load

- Room hierarchy is preserved on save
- Biome assignments exported with map data
- All wall and floor transforms maintained
- Metadata stored in entity components for reconstruction

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Paint tool not working | Select a prefab first |
| Whitebox too small | Drag further; minimum size enforced |
| Room not grouped | Check RoomGroupingSystem is initialized |
| Biome selector missing | Activate Wall Drafting mode first |
| Hierarchy not showing | Check scene graph registration |

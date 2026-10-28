# Plan: Aurelia Mode 144fps

## Current State
- FPS fixes already committed: instanced prop chunking (256m), cull pass matrix optimization, single pack presentation
- Shadow maps at 1024x1024 for all lights
- 76+ meshes with castShadow=true in world builder
- 15k+ culling entries
- Procedural models built synchronously on first use (169 models)
- Weather system, pathfinding nav mesh rebuild during world build

## Bottlenecks (by impact)

### 1. Shadow rendering (highest impact)
- 5+ lights with 1024x1024 shadow maps
- 76+ individual meshes with castShadow=true
- Per-light shadow culling runs on 15k+ entries
- PointLight shadows = 6 cube faces each

### 2. Draw calls
- Many individual meshes (not instanced)
- Each mesh = separate draw call
- No LOD system for distant objects

### 3. Per-frame CPU overhead
- CullingSystem runs on all 15k+ entries every frame
- FrontierPackPresenter.present() iterates all mobs
- DummyEnemySystem.update() processes all entities
- Weather system particle updates

### 4. Procedural model generation
- 169 models built synchronously on first use
- Each model = multiple primitives + materials
- No caching of built models across instances

## Implementation Plan

### Phase 1: Shadow optimization (biggest win)
1. Reduce shadow map size to 512x512 for non-sun lights
2. Disable castShadow on small props (rocks, debris, vegetation)
3. Reduce shadow-casting light count (merge nearby lights)
4. Set shadow.bias and shadow.radius for better performance

### Phase 2: Culling optimization
1. Increase cullMaxDistance for instanced props (already 660)
2. Skip culling for objects with no shadow (receiveShadow only)
3. Batch non-instanced meshes into instanced groups

### Phase 3: Render optimization
1. Enable frustum culling on all meshes (currently disabled for culled objects)
2. Use MeshLambertMaterial (already standard) but ensure no expensive materials
3. Reduce texture sizes
4. Disable anti-aliasing in dev mode (or use FXAA)

### Phase 4: CPU optimization
1. Throttle CullingSystem to every 2nd frame
2. Cache procedural model instances (reuse across mobs)
3. Reduce weather particle count
4. Skip pathfinding updates when no enemies nearby

## Implementation Order
1. Shadow map size reduction (immediate, low risk)
2. Disable castShadow on small props (immediate, low risk)
3. Throttle culling to every 2nd frame (medium risk)
4. Reduce weather particle count (low risk)
5. Cache procedural models (medium risk)

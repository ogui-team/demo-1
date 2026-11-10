/**
 * Lighting component: ambient light, hemisphere light, sun, background,
 * fog, vertex colors, and caravan spawn.
 */

import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { WorldBuildContext } from './AureliaFrontierWorldBuilderContext';
import { ensureVertexColorsForGroup } from '@engine/2-systems/render/VertexAO';

export function buildLighting(ctx: WorldBuildContext): void {
  // ── Lighting and atmosphere ───────────────────────────────────────────────
  const ambient = new THREE.AmbientLight(0xcfe4f2, 0.62);
  ambient.name = 'aurelia_ambient_light';
  ctx.root.add(ambient);

  const hemisphere = new THREE.HemisphereLight(0xd8ecfa, 0x4f6a3a, 0.58);
  hemisphere.name = 'aurelia_hemisphere_light';
  ctx.root.add(hemisphere);

  const sun = new THREE.DirectionalLight(0xfff0c8, 1.25);
  sun.name = 'aurelia_sun';
  sun.position.set(-260, 420, 210);
  // FALSE, DELIBERATELY — Aurelia's shadows come from the camera-following
  // global sun, not a one-cascade createLevelSun here.
  sun.castShadow = false;
  ctx.root.add(sun);
  ctx.root.add(sun.target);

  const scene = Engine.getEngineScene();
  if (scene) {
    scene.background = new THREE.Color(0x9fd0e8);
    (scene as THREE.Scene & { fog?: THREE.FogExp2 }).fog = new THREE.FogExp2(0x9fd0e8, 0.009);
  }

  // Vertex colors: geometries without a color attribute render black at draw
  // time (WebGL supplies (0,0,0,1)). This fills missing attributes with a
  // neutral base for instanced rocks/bushes/trunks and raw landmark meshes.
  // Does NOT bake AO — that belongs to models built through shared.ts.
  ensureVertexColorsForGroup(ctx.root);

  if (scene) {
    scene.add(ctx.root);
  }
  ctx.registerStaticLevelGeometryForCulling(ctx.root);
  void ctx.report('Ready', 1);

  // ── Spawn the caravan wagon at Castle Gate ──────────────────────────────
  const caravanSystem = (window as any).__caravanSystem as {
    startConvoy: (id: string, ownerId: string, waypointId?: string) => { id: string } | null;
  } | undefined;
  if (caravanSystem) {
    const localId = Engine.getRuntimePlayerId?.() ?? 'local_player';
    caravanSystem.startConvoy('convoy_1', localId, 'castle_gate');
  }
}

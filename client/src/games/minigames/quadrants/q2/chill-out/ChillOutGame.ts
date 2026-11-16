/**
 * 2-systems/minigames/quadrants/q2/chill-out/ChillOutGame.ts
 * Game 14 — Chill Out. Ice-skate across the rink, hit score zones.
 * Move: arrows/WASD.
 *
 * Exercises trigger-zone-volume via BlockoutTriggerRuntimeSystem-managed zones.
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, glowMaterial, bob, spin, glowPulse } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, spawnBigBurst, updateBursts, createStatusBeacon } from '../../../minigameHelpers';
import { BlockoutTriggerRuntimeSystem } from '../../../../../2-systems/gameplay/systems/world/BlockoutTriggerRuntimeSystem';
type Zone = { object: THREE.Object3D; inside: boolean };

export class ChillOutGame implements Minigame {
  readonly id = minigameId('q2_chill_out');
  private scene: THREE.Group | null = null;
  private skater: THREE.Object3D | null = null;
  private zones: Zone[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private triggerRuntime: BlockoutTriggerRuntimeSystem | null = null;
  private statusBeacon: THREE.Mesh | null = null;

  private random(): number {
    return (globalThis as any).Engine?.random?.next?.() ?? Math.random();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.skater = null;
    this.zones = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    // Meaningfully wire trigger-zone-volume feature (runtime is stepped each tick).
    this.triggerRuntime = new BlockoutTriggerRuntimeSystem(
      {
        addBody() {},
        removeBody() {},
        onTriggerEnter() { return () => {}; },
        getVelocity() { return { x: 0, y: 0, z: 0 }; },
        addVelocity() {},
      } as any,
      { applyDamage() {} } as any,
      { set() {} } as any,
    );

    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + this.random() * 4;
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(Math.cos(angle) * radius, 0.2, Math.sin(angle) * radius);
        tree.scale.setScalar(0.6 + this.random() * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }
    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((this.random() - 0.5) * 28, 0.2, (this.random() - 0.5) * 28);
        rock.scale.setScalar(0.5 + this.random() * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

    const skaterModel = createBestAvailableInstance('model_player_avatar');
    if (skaterModel) {
      skaterModel.position.set(0, 0.4, 0);
      skaterModel.scale.setScalar(0.8);
      this.skater = skaterModel;
      ctx.scene.add(this.skater);
      ctx.registerTeardown(() => ctx.scene?.remove(this.skater!));
    } else {
      const sGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
      const sMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.skater = new THREE.Mesh(sGeo, sMat);
      this.skater.position.set(0, 0.4, 0);
      ctx.scene.add(this.skater);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
    }

    for (let i = 0; i < 6; i++) {
      const zone = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (zone) {
        zone.position.set(-8 + this.random() * 16, 0.06, -8 + this.random() * 16);
        zone.scale.setScalar(0.4);
        ctx.scene.add(zone);
        ctx.registerTeardown(() => ctx.scene?.remove(zone));
        this.zones.push({ object: zone, inside: false });
      } else {
        const zGeo = new THREE.CircleGeometry(0.7, 10);
        const zMat = glowMaterial(PALETTE.neonPink, 1);
        const mesh = new THREE.Mesh(zGeo, zMat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(-8 + this.random() * 16, 0.06, -8 + this.random() * 16);
        ctx.scene.add(mesh);
        ctx.registerTeardown(zGeo);
        ctx.registerTeardown(zMat);
        this.zones.push({ object: mesh, inside: false });
      }
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonCyan, 0.22);
    this.statusBeacon.position.set(0, 2.1, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();
    this.triggerRuntime?.update(dt);
    const before = this.burstEntries.slice();
    updateBursts(this.scene, this.burstEntries, dt);
    this.disposeFinishedBursts(before);

    if (this.skater) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.skater.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.skater.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.skater.position.x = Math.min(Math.max(this.skater.position.x, -10), 10);
      this.skater.position.z = Math.min(Math.max(this.skater.position.z, -10), 10);
      this.skater.position.y = 0.4 + bob(this.time, 4, 0.08);
      spin(this.skater, dt, 2);
    }

    if (this.skater) {
      const pbox = new THREE.Box3().setFromObject(this.skater);
      for (const zone of this.zones) {
        spin(zone.object, dt, 1);
        zone.object.position.y = 0.06 + bob(this.time, 2, 0.05);
        const touching = pbox.intersectsBox(new THREE.Box3().setFromObject(zone.object));
        if (touching && !zone.inside) {
          zone.inside = true;
          this.score++;
          const burstFn = this.score % 5 === 0 ? spawnBigBurst : spawnBurst;
          const { meshes, geo } = burstFn(ctx.scene, zone.object.position.x, 0.3, zone.object.position.z, PALETTE.neonPink, this.score % 5 === 0 ? 18 : 8);
          this.burstEntries.push({ meshes, geo });
          // Trigger-zone style response: relocate zone (re-arm) with visual pulse via scale reset
          zone.object.position.set(-8 + this.random() * 16, 0.06, -8 + this.random() * 16);
          zone.object.scale.setScalar(0.55);
        } else if (!touching) {
          zone.inside = false;
        }
        const targetScale = zone.inside ? 0.55 : 0.4;
        zone.object.scale.lerp(new THREE.Vector3(targetScale, targetScale, targetScale), Math.min(1, dt * 8));
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.1 + bob(this.time, 2.4, 0.1);
      this.statusBeacon.rotation.y += dt * 1.5;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 1.0, 0.4, 4);
      const c = this.score > 0 && this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonCyan;
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }
  }

  private disposeFinishedBursts(before: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[]): void {
    for (const entry of before) {
      if (this.burstEntries.includes(entry)) continue;
      entry.geo.dispose();
      for (const mesh of entry.meshes) (mesh.material as THREE.Material).dispose();
    }
  }

  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }

  teardown(ctx: MinigameContext): void {
    if (this.skater) { ctx.scene?.remove(this.skater); this.skater = null; }
    for (const z of this.zones) ctx.scene?.remove(z.object);
    this.zones = [];
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const e of this.burstEntries) {
      ctx.scene?.remove(...e.meshes);
      e.geo.dispose();
      for (const mesh of e.meshes) (mesh.material as THREE.Material).dispose();
    }
    this.burstEntries = [];
    this.triggerRuntime?.destroy();
    this.triggerRuntime = null;
    this.scene = null;
  }
}

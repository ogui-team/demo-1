/**
 * 2-systems/minigames/quadrants/q3/crazy-shuffle/CrazyShuffleGame.ts
 * Game 30 — Crazy Shuffle. Match colors as the wheel rotates.
 * Move selector: arrows/WASD. Lock match: Space/pointer.
 *
 * Feature: polar-rotation-selector (PolarSelector drives selector angle/index).
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, glowMaterial, mat, bob, pulse } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { PolarSelector } from '../../../../../2-systems/gameplay/systems/selection/PolarSelector';

const rnd = (): number => (globalThis as any).Engine?.random?.next?.() ?? Math.random();

export class CrazyShuffleGame implements Minigame {
  readonly id = minigameId('q3_crazy_shuffle');

  private scene: THREE.Group | null = null;
  private wheel: THREE.Group | null = null;
  private segments: THREE.Object3D[] = [];
  private segmentColors: number[] = [];
  private selector: THREE.Object3D | null = null;
  private targetBeacon: THREE.Mesh | null = null;
  private selAngle = 0;
  private score = 0;
  private misses = 0;
  private time = 0;
  private wheelAngle = 0;
  private wheelSpeed = 0.9;
  private targetIndex = 0;
  private cooldown = 0;
  private prevAction = false;
  private gameOver = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private polarSelector: PolarSelector | null = null;
  private env: THREE.Object3D[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.score = 0;
    this.misses = 0;
    this.time = 0;
    this.wheelAngle = 0;
    this.wheelSpeed = 0.9;
    this.selAngle = 0;
    this.cooldown = 0;
    this.prevAction = false;
    this.gameOver = false;
    this.burstEntries = [];
    this.segments = [];
    this.segmentColors = [];
    this.env = [];
    this.wheel = null;
    this.selector = null;
    this.targetBeacon = null;

    // ── Environment ──
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2;
      const radius = 22 + rnd() * 4;
      const tree = createBestAvailableInstance(i % 2 === 0 ? 'model_tree_pine' : 'model_tree_dead');
      if (tree) {
        tree.position.set(Math.cos(angle) * radius, 0.2, Math.sin(angle) * radius);
        tree.scale.setScalar(0.6 + rnd() * 0.4);
        ctx.scene.add(tree);
        this.env.push(tree);
      }
    }
    for (let i = 0; i < 6; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((rnd() - 0.5) * 24, 0.2, (rnd() - 0.5) * 24);
        rock.scale.setScalar(0.45 + rnd() * 0.5);
        ctx.scene.add(rock);
        this.env.push(rock);
      }
    }

    this.wheel = new THREE.Group();
    ctx.scene.add(this.wheel);

    const colors = [PALETTE.neonRed, PALETTE.neonGreen, PALETTE.neonCyan, PALETTE.neonYellow];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const color = colors[i];
      let seg: THREE.Object3D;
      const model = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (model) {
        model.scale.setScalar(0.35);
        model.traverse((child) => {
          if (child instanceof THREE.Mesh && child.material) {
            const m = child.material as THREE.MeshStandardMaterial | THREE.MeshPhongMaterial;
            if ('emissive' in m) {
              m.emissive = new THREE.Color(color);
              m.emissiveIntensity = 0.35;
            }
          }
        });
        seg = model;
      } else {
        const geo = new THREE.CylinderGeometry(0.55, 0.55, 0.25, 12);
        const material = glowMaterial(color, 0.8);
        seg = new THREE.Mesh(geo, material);
        ctx.registerTeardown(geo);
        ctx.registerTeardown(material);
      }
      seg.position.set(Math.cos(a) * 1.8, 0.35, Math.sin(a) * 1.8);
      seg.rotation.y = -a + Math.PI / 2;
      this.wheel.add(seg);
      this.segments.push(seg);
      this.segmentColors.push(color);
    }

    // Selector indicator driven by PolarSelector
    const selectorModel = createBestAvailableInstance('model_player_avatar');
    if (selectorModel) {
      selectorModel.scale.setScalar(0.35);
      this.selector = selectorModel;
    } else {
      const sGeo = new THREE.ConeGeometry(0.18, 0.55, 4);
      const sMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.selector = new THREE.Mesh(sGeo, sMat);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
    }
    this.selector.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.selector);

    // Target color beacon above center
    const bGeo = new THREE.SphereGeometry(0.22, 12, 12);
    const bMat = glowMaterial(colors[0], 1.4);
    this.targetBeacon = new THREE.Mesh(bGeo, bMat);
    this.targetBeacon.position.set(0, 1.6, 0);
    ctx.scene.add(this.targetBeacon);
    ctx.registerTeardown(bGeo);
    ctx.registerTeardown(bMat);

    this.polarSelector = new PolarSelector({ optionCount: 4, radius: 2.5, startAngle: 0 });
    this.targetIndex = Math.floor(rnd() * 4);
    this.updateTargetBeacon();
  }

  private updateTargetBeacon(): void {
    if (!this.targetBeacon) return;
    const m = this.targetBeacon.material as THREE.MeshPhongMaterial;
    m.color.setHex(this.segmentColors[this.targetIndex] ?? PALETTE.neonCyan);
    m.emissive.setHex(this.segmentColors[this.targetIndex] ?? PALETTE.neonCyan);
  }

  private disposeBurstEntry(scene: THREE.Group | null, e: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }): void {
    scene?.remove(...e.meshes);
    for (const m of e.meshes) {
      if (Array.isArray(m.material)) m.material.forEach((mm) => mm.dispose());
      else (m.material as THREE.Material)?.dispose();
    }
    e.geo.dispose();
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();
    this.cooldown = Math.max(0, this.cooldown - dt);

    const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
    const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
    const action = keys.has('Space') || keys.has(' ') || input?.pointerDown === true;
    const actionPressed = action && !this.prevAction;
    this.prevAction = action;

    if (!this.gameOver) {
      if (left) this.selAngle -= dt * 3.2;
      if (right) this.selAngle += dt * 3.2;
      this.wheelAngle += dt * this.wheelSpeed;
      this.wheelSpeed = 0.9 + Math.min(1.4, this.score * 0.04);
    }

    if (this.wheel) this.wheel.rotation.y = this.wheelAngle;

    this.polarSelector?.setAngle(this.selAngle);
    const selection = this.polarSelector?.select();
    if (selection && this.selector) {
      this.selector.position.set(selection.position.x, 0.45, selection.position.z);
      this.selector.lookAt(0, 0.45, 0);
    }

    if (this.targetBeacon) {
      this.targetBeacon.position.y = 1.6 + bob(this.time, 3, 0.1);
      this.targetBeacon.scale.setScalar(pulse(this.time, 4, 0.9, 1.15));
    }

    if (!this.gameOver && actionPressed && this.cooldown <= 0 && selection) {
      this.cooldown = 0.22;
      // Segment under selector: compare selector angle to wheel-rotated segment angles
      const sel = ((this.selAngle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      let chosen = 0;
      let best = Infinity;
      for (let i = 0; i < 4; i++) {
        const a = (((i / 4) * Math.PI * 2 + this.wheelAngle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
        let diff = Math.abs(a - sel);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        if (diff < best) { best = diff; chosen = i; }
      }
      const hit = chosen === this.targetIndex;
      const seg = this.segments[chosen];
      if (seg) {
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          seg.getWorldPosition(new THREE.Vector3()).x,
          0.5,
          seg.getWorldPosition(new THREE.Vector3()).z,
          hit ? this.segmentColors[chosen] : PALETTE.slateGray,
          hit ? 10 : 4,
        );
        this.burstEntries.push({ meshes, geo });
      }
      if (hit) {
        this.score += 1;
        this.targetIndex = Math.floor(rnd() * 4);
        this.updateTargetBeacon();
      } else {
        this.misses += 1;
        if (this.misses >= 5) this.gameOver = true;
      }
    }

    // Dim wheel when over
    if (this.gameOver && this.wheel) {
      this.wheel.rotation.y += dt * 0.2;
    }

    updateBursts(this.scene, this.burstEntries, dt);
    // dispose fully-dead burst entries geos/materials
    for (let i = this.burstEntries.length - 1; i >= 0; i--) {
      if (this.burstEntries[i].meshes.length === 0) {
        this.disposeBurstEntry(this.scene, this.burstEntries[i]);
        this.burstEntries.splice(i, 1);
      }
    }
  }

  getScore(): number {
    return this.score;
  }

  teardown(ctx: MinigameContext): void {
    if (this.wheel) ctx.scene?.remove(this.wheel);
    if (this.selector) { ctx.scene?.remove(this.selector); this.selector = null; }
    if (this.targetBeacon) { ctx.scene?.remove(this.targetBeacon); this.targetBeacon = null; }
    for (const e of this.env) ctx.scene?.remove(e);
    this.env = [];
    this.segments = [];
    for (const e of this.burstEntries) this.disposeBurstEntry(ctx.scene, e);
    this.burstEntries = [];
    this.wheel = null;
    this.scene = null;
  }
}

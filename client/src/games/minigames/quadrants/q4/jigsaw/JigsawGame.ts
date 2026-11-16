/**
 * 2-systems/minigames/quadrants/q4/jigsaw/JigsawGame.ts
 * Game 49 — Jigsaw. Arrange pieces into the glowing zone.
 * Move cursor: arrows/WASD. Grab/release: Space/pointer.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin, glowPulse } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, spawnBigBurst, updateBursts, createStatusBeacon } from '../../../minigameHelpers';
import { GrabRelease } from '../../../../../2-systems/gameplay/systems/interaction/GrabRelease';

export class JigsawGame implements Minigame {
  readonly id = minigameId('q4_jigsaw');

  private scene: THREE.Group | null = null;
  private cursor: THREE.Object3D | null = null;
  private pieces: THREE.Object3D[] = [];
  private held: THREE.Object3D | null = null;
  private zone: THREE.Object3D | null = null;
  private placed = 0;
  private time = 0;
  private complete = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private grabRelease: GrabRelease | null = null;
  private statusBeacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.pieces = [];
    this.held = null;
    this.placed = 0;
    this.time = 0;
    this.complete = false;
    this.burstEntries = [];
    this.statusBeacon = null;

    // ── Environment: trees around the arena ──
    const treePositions: [number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 4;
      treePositions.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
    }
    for (let i = 0; i < treePositions.length; i++) {
      const [x, z] = treePositions[i];
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(x, 0.2, z);
        tree.scale.setScalar(0.6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }

    // ── Rocks ──
    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28, 0.2, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28);
        rock.scale.setScalar(0.5 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

    // ── Zone: player avatar model ──
    const zoneModel = createBestAvailableInstance('model_player_avatar');
    if (zoneModel) {
      zoneModel.position.set(0, 0.06, 0);
      zoneModel.scale.setScalar(1.5);
      this.zone = zoneModel;
      ctx.scene.add(this.zone);
      ctx.registerTeardown(() => ctx.scene?.remove(this.zone!));
    } else {
      const cGeo = new THREE.CircleGeometry(1.2, 12);
      const cMat = glowMaterial(PALETTE.neonCyan, 1);
      this.zone = new THREE.Mesh(cGeo, cMat);
      this.zone.rotation.x = -Math.PI / 2;
      this.zone.position.set(0, 0.06, 0);
      ctx.scene.add(this.zone);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
    }

    // ── Cursor: player avatar model ──
    const cursorModel = createBestAvailableInstance('model_player_avatar');
    if (cursorModel) {
      cursorModel.position.set(0, 0.4, 0);
      cursorModel.scale.setScalar(0.5);
      this.cursor = cursorModel;
      ctx.scene.add(this.cursor);
      ctx.registerTeardown(() => ctx.scene?.remove(this.cursor!));
    } else {
      const cuGeo = new THREE.SphereGeometry(0.2, 8, 8);
      const cuMat = mat(PALETTE.neonYellow);
      this.cursor = new THREE.Mesh(cuGeo, cuMat);
      this.cursor.position.set(0, 0.4, 0);
      ctx.scene.add(this.cursor);
      ctx.registerTeardown(cuGeo);
      ctx.registerTeardown(cuMat);
    }

    this.grabRelease = new GrabRelease({
      allowReGrab: false,
    });

    // ── Pieces: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const piece = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (piece) {
        piece.position.set(-2 + i * 1.5, 0.4, 0);
        piece.scale.setScalar(0.4);
        ctx.scene.add(piece);
        ctx.registerTeardown(() => ctx.scene?.remove(piece));
        this.pieces.push(piece);
      } else {
        const pGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
        const pMat = mat(PALETTE.slateGray);
        const piece = new THREE.Mesh(pGeo, pMat);
        piece.position.set(-2 + i * 1.5, 0.4, 0);
        ctx.scene.add(piece);
        ctx.registerTeardown(pGeo);
        ctx.registerTeardown(pMat);
        this.pieces.push(piece);
      }
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonCyan, 0.22);
    this.statusBeacon.position.set(0, 2.2, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cursor) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cursor.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.cursor.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.cursor.position.x = Math.min(Math.max(this.cursor.position.x, -3), 3);
      this.cursor.position.z = Math.min(Math.max(this.cursor.position.z, -3), 3);
      this.cursor.position.y = 0.4 + bob(this.time, 3, 0.05);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && !this.held) {
      const gr = this.grabRelease?.update(true);
      if (gr?.grabPressed) {
        for (const p of this.pieces) {
          if (this.cursor && this.cursor.position.distanceTo(p.position) < 0.8) {
            this.held = p;
            p.traverse((child) => {
              if (child instanceof THREE.Mesh) {
                (child.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonCyan);
              }
            });
            break;
          }
        }
      }
    }
    if (!(keys.has('Space') || input?.pointerDown === true) && this.held) {
      const gr = this.grabRelease?.update(false);
      if (gr?.grabReleased) {
        this.held.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            (child.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.slateGray);
          }
        });
        this.held = null;
      }
    }

    if (this.held && this.cursor) {
      this.held.position.x = this.cursor.position.x;
      this.held.position.z = this.cursor.position.z;
      this.held.position.y = 0.4;
      if (this.zone && this.held.position.distanceTo(this.zone.position) < 1) {
        this.scene?.remove(this.held);
        this.pieces = this.pieces.filter(p => p !== this.held);
        this.placed++;
        this.held = null;
        const burstFn = (this.complete || this.pieces.length === 0) ? spawnBigBurst : spawnBurst;
        const { meshes, geo } = burstFn(
          ctx.scene,
          this.zone.position.x,
          this.zone.position.y,
          this.zone.position.z,
          (this.pieces.length === 0) ? PALETTE.neonGreen : PALETTE.neonCyan,
          (this.pieces.length === 0) ? 18 : 10,
        );
        this.burstEntries.push({ meshes, geo });
        if (!this.complete && this.pieces.length === 0) {
          this.complete = true;
          const { meshes: m2, geo: g2 } = spawnBigBurst(ctx.scene, this.zone.position.x, 0.8, this.zone.position.z, PALETTE.gold, 22);
          this.burstEntries.push({ meshes: m2, geo: g2 });
        }
      }
    }
    if (this.cursor) spin(this.cursor, dt, 2);
    for (const p of this.pieces) spin(p, dt, 1);

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.2 + bob(this.time, 2.1, 0.1);
      this.statusBeacon.rotation.y += dt * 1.4;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, this.complete ? 1.3 : 1.0, 0.35, 4);
      const c = this.complete ? PALETTE.gold : (this.held ? PALETTE.neonYellow : PALETTE.neonCyan);
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.placed;
  }
  teardown(ctx: MinigameContext): void {
    if (this.cursor) { ctx.scene?.remove(this.cursor); this.cursor = null; }
    if (this.zone) { ctx.scene?.remove(this.zone); this.zone = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const p of this.pieces) ctx.scene?.remove(p);
    this.pieces = [];
    for (const e of this.burstEntries) {
      for (const m of e.meshes) ctx.scene?.remove(m);
      e.geo.dispose();
    }
    this.burstEntries = [];
  }
}

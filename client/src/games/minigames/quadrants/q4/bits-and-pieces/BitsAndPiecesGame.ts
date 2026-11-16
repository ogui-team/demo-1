/**
 * 2-systems/minigames/quadrants/q4/bits-and-pieces/BitsAndPiecesGame.ts
 * Game 42 — Bits and Pieces. Collect scattered neon pieces.
 * Move: arrows/WASD.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { InstancedField } from '../../../../../2-systems/render/InstancedField';

export class BitsAndPiecesGame implements Minigame {
  readonly id = minigameId('q4_bits_and_pieces');

  private scene: THREE.Group | null = null;
  private player: THREE.Object3D | null = null;
  private pieces: THREE.Object3D[] = [];
  private envObjects: THREE.Object3D[] = [];
  private sparkleMesh: THREE.InstancedMesh | null = null;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private instancedField: InstancedField | null = null;

  private disposeBurstEntry(entry: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }): void {
    this.scene?.remove(...entry.meshes);
    for (const mesh of entry.meshes) {
      const material = mesh.material;
      if (Array.isArray(material)) for (const m of material) m.dispose();
      else (material as THREE.Material).dispose();
    }
    entry.geo.dispose();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.pieces = [];
    this.envObjects = [];
    this.sparkleMesh = null;
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.instancedField = null;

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
        this.envObjects.push(tree);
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
        this.envObjects.push(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

    // ── Player: player avatar model ──
    const playerModel = createBestAvailableInstance('model_player_avatar');
    if (playerModel) {
      playerModel.position.set(0, 0.4, 0);
      playerModel.scale.setScalar(0.7);
      this.player = playerModel;
      ctx.scene.add(this.player);
      ctx.registerTeardown(() => ctx.scene?.remove(this.player!));
    } else {
      const pGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
      const pMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.player = new THREE.Mesh(pGeo, pMat);
      this.player.position.set(0, 0.4, 0);
      ctx.scene.add(this.player);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
    }

    // ── Pieces: tiki witchdoctor models ──
    for (let i = 0; i < 20; i++) {
      const piece = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (piece) {
        piece.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 0.3, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14);
        piece.scale.setScalar(0.3);
        ctx.scene.add(piece);
        ctx.registerTeardown(() => ctx.scene?.remove(piece));
        this.pieces.push(piece);
      } else {
        const piGeo = new THREE.IcosahedronGeometry(0.18, 1);
        const piMat = glowMaterial(PALETTE.neonYellow, 1);
        const pieceMesh = new THREE.Mesh(piGeo, piMat);
        pieceMesh.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 0.3, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14);
        ctx.scene.add(pieceMesh);
        ctx.registerTeardown(piGeo);
        ctx.registerTeardown(piMat);
        this.pieces.push(pieceMesh);
      }
    }

    // Meaningfully exercise instanced-collectible-field: a shimmering instanced field around collectibles.
    const sparkleGeo = new THREE.OctahedronGeometry(0.08, 0);
    const sparkleMat = glowMaterial(PALETTE.neonCyan, 0.8);
    const sparkleCount = 48;
    this.instancedField = new InstancedField(sparkleGeo, sparkleMat, sparkleCount);
    const sparkleMesh = this.instancedField.getMesh();
    this.sparkleMesh = sparkleMesh;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < sparkleCount; i++) {
      dummy.position.set(
        (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 16,
        0.08 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.4,
        (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 16,
      );
      const s = 0.6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.8;
      dummy.scale.setScalar(s);
      dummy.rotation.y = ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * Math.PI * 2;
      dummy.updateMatrix();
      sparkleMesh.setMatrixAt(i, dummy.matrix);
    }
    sparkleMesh.instanceMatrix.needsUpdate = true;
    ctx.scene.add(sparkleMesh);
    ctx.registerTeardown(() => ctx.scene?.remove(sparkleMesh));
    ctx.registerTeardown(() => this.instancedField?.dispose());
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();
    const speed = 5;

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
      const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
      const up = keys.has('ArrowUp') || keys.has('KeyW') || keys.has('w');
      const down = keys.has('ArrowDown') || keys.has('KeyS') || keys.has('s');
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * speed * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * speed * dt;
      this.player.position.x = THREE.MathUtils.clamp(this.player.position.x, -7, 7);
      this.player.position.z = THREE.MathUtils.clamp(this.player.position.z, -7, 7);
      this.player.position.y = 0.4 + bob(this.time, 3, 0.08);
      spin(this.player, dt, 2);
    }

    if (this.instancedField) {
      const mesh = this.instancedField.getMesh();
      mesh.rotation.y += dt * 0.15;
      const s = 1 + Math.sin(this.time * 1.5) * 0.03;
      mesh.scale.setScalar(s);
    }

    const pbox = this.player ? new THREE.Box3().setFromObject(this.player) : null;
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const piece = this.pieces[i];
      spin(piece, dt, 2.2);
      piece.position.y = 0.3 + Math.sin(this.time * 1.6 + i) * 0.1;
      // gentle drift keeps the field lively
      piece.position.x += Math.sin(this.time + i * 0.7) * dt * 0.15;
      piece.position.z += Math.cos(this.time * 0.8 + i) * dt * 0.15;
      piece.position.x = THREE.MathUtils.clamp(piece.position.x, -7.5, 7.5);
      piece.position.z = THREE.MathUtils.clamp(piece.position.z, -7.5, 7.5);
      if (pbox?.intersectsBox(new THREE.Box3().setFromObject(piece))) {
        this.scene?.remove(piece);
        this.pieces.splice(i, 1);
        this.score++;
        const { meshes, geo } = spawnBurst(ctx.scene, piece.position.x, piece.position.y, piece.position.z, PALETTE.neonYellow, 7);
        this.burstEntries.push({ meshes, geo });

        const np = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (np) {
          np.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 0.3, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14);
          np.scale.setScalar(0.28 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.08);
          ctx.scene.add(np);
          ctx.registerTeardown(() => ctx.scene?.remove(np));
          this.pieces.push(np);
        } else {
          const piGeo = new THREE.IcosahedronGeometry(0.18, 1);
          const piMat = glowMaterial(PALETTE.neonYellow, 1);
          const npMesh = new THREE.Mesh(piGeo, piMat);
          npMesh.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 0.3, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14);
          ctx.scene.add(npMesh);
          ctx.registerTeardown(piGeo);
          ctx.registerTeardown(piMat);
          this.pieces.push(npMesh);
        }
      }
    }

    for (let i = this.burstEntries.length - 1; i >= 0; i--) {
      const entry = this.burstEntries[i];
      if (!updateBursts(this.scene, [entry], dt)) {
        this.disposeBurstEntry(entry);
        this.burstEntries.splice(i, 1);
      }
    }
  }

  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const p of this.pieces) ctx.scene?.remove(p);
    this.pieces = [];
    for (const obj of this.envObjects) ctx.scene?.remove(obj);
    this.envObjects = [];
    if (this.sparkleMesh) { ctx.scene?.remove(this.sparkleMesh); this.sparkleMesh = null; }
    for (const e of this.burstEntries) this.disposeBurstEntry(e);
    this.burstEntries = [];
    this.instancedField?.dispose();
    this.instancedField = null;
    this.scene = null;
  }
}

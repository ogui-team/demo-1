import * as THREE from 'three';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { getGeneratedItemTexture } from '@engine/2-systems/render/ui/GeneratedItemTextures';
import { addToViewModelLayer, isViewModelLayerOccupied, viewModelScene } from '@engine/2-systems/render/ViewModelLayer';

/**
 * The slice of ToolbarSystem this system reads.
 *
 * Structural rather than an imported type: `ToolbarSystem` is owned by the
 * 4-runtime inventory stack, and naming it here would reintroduce exactly the
 * upward import this interface replaced (see the constructor note).
 */
interface ViewModelToolbarPort {
  getActiveSlot(): { itemId?: string | null } | null | undefined;
}

interface ViewModelSystemConfig {
  getCamera: () => THREE.Camera | null;
  getScene: () => THREE.Scene | null;
  getLocalPlayerId: () => string | null;
  /**
   * Optional toolbar resolver, injected by the 4-runtime bootstrap.
   *
   * WHY THIS IS A PARAMETER AND NOT AN IMPORT
   * ===========================================
   * This file previously read `Engine.getToolbarSystem()` directly, importing
   * `@engine/4-runtime/runtime/foundation/Engine` — a 2-systems file importing
   * from 4-runtime, which `validate-layer-boundaries.mjs` rejects as an
   * UPWARD_LAYER_VIOLATION.
   *
   * The import was introduced to fix a real bug: the previous
   * `(globalThis as any).Engine?.getToolbarSystem?.()` returned `null` on every
   * frame, because `mountEngineGlobalProxy()` publishes only
   * `{time, random, timer, getEngineScene}` on `globalThis.Engine` — the full
   * facade lives on `__Engine`. So `itemId` was permanently `null` and both
   * viewmodel roots stayed hidden all session while the system kept ticking.
   *
   * Injection keeps that fix and drops the layer break: the same
   * `Engine.getToolbarSystem` call now happens in the bootstrap, which is
   * allowed to know both layers, and the resolved function is handed in. This
   * mirrors `WeaponPresentationSystem`, which solves the identical problem in
   * the same layer the same way.
   *
   * Optional, because a build without the inventory stack must still run: the
   * system then sees no toolbar and draws no item preview.
   */
  getToolbarSystem?: () => ViewModelToolbarPort | null;
}

export class ViewModelSystem {
  private readonly getCamera: () => THREE.Camera | null;
  private readonly getScene: () => THREE.Scene | null;
  private readonly getLocalPlayerId: () => string | null;
  /**
   * A FIELD, not a bare call, so it can default to a null resolver: a build
   * without the inventory stack must still run rather than throw on frame one.
   */
  private readonly getToolbarSystem: () => ViewModelToolbarPort | null;
  private readonly viewModelRoot = new THREE.Group();
  private readonly itemPreviewRoot = new THREE.Group();
  private readonly orbGroup = new THREE.Group();
  private readonly frostRingGroup = new THREE.Group();
  private readonly poisonPodGroup = new THREE.Group();
  private readonly ringGroup = new THREE.Group();
  private palmMesh: THREE.Mesh | null = null;
  private tomeBookMesh: THREE.Mesh | null = null;
  private currentPreviewItemId: string | null = null;
  private time = 0;
  private castKick = 0;
  private readonly itemPreviewBasePosition = new THREE.Vector3(0.26, -0.2, -0.42);
  private readonly itemPreviewScale = 0.72;
  private readonly tempPosition = new THREE.Vector3();
  private readonly tempQuaternion = new THREE.Quaternion();
  private readonly tempLocalQuaternion = new THREE.Quaternion();
  private readonly tempEuler = new THREE.Euler();

  constructor(config: ViewModelSystemConfig) {
    this.getCamera = config.getCamera;
    this.getScene = config.getScene;
    this.getLocalPlayerId = config.getLocalPlayerId;
    this.getToolbarSystem = config.getToolbarSystem ?? (() => null);

    this.buildFireballViewModel();
    this.buildFrostNovaViewModel();
    this.buildPoisonSeedViewModel();
    this.viewModelRoot.visible = false;
    this.viewModelRoot.renderOrder = 14;
    this.itemPreviewRoot.visible = false;
    this.itemPreviewRoot.renderOrder = 999;
    this.itemPreviewRoot.scale.setScalar(this.itemPreviewScale);
    // Both roots live in the first-person layer now, NOT in the world scene, so
    // `snapshotAuthoredSceneRoot()` can no longer reach them. The flags stay
    // anyway: they are the contract any future re-parenting has to honour, and a
    // stale viewmodel inside a restored editor world is not a bug worth
    // rediscovering.
    this.viewModelRoot.userData.editorTransient = true;
    this.itemPreviewRoot.userData.editorTransient = true;

    (gameBus as any).on('abilityCast', (payload: any) => {
      if (payload?.abilityId !== 'ability_fireball') {
        return;
      }
      if (payload.entityId !== this.getLocalPlayerId()) {
        return;
      }
      this.castKick = 1;
    });
  }

  update(dt: number): void {
    this.time += dt;
    this.mountToScene();

    const camera = this.getCamera();
    if (!camera) {
      return;
    }
    camera.updateMatrixWorld(true);

    const toolbarSlot = this.getToolbarSystem()?.getActiveSlot();
    const itemId = toolbarSlot?.itemId ?? null;
    // Weapons belong to WeaponPresentationSystem (real per-weapon model with
    // recoil + equip clip). This system owns held NON-weapon items — tomes —
    // which get a proper procedural viewmodel instead of a floating cube.
    const isTome = Boolean(itemId) && String(itemId).startsWith('tome_');
    const showTome = Boolean(this.getLocalPlayerId()) && isTome;
    const showItemPreview = false;
    const swayX = Math.sin(this.time * 1.9) * 0.012;
    const swayY = Math.cos(this.time * 2.4) * 0.01;

    this.viewModelRoot.visible = showTome;
    this.itemPreviewRoot.visible = showItemPreview;
    if (showItemPreview && itemId) {
      this.updateItemPreview(itemId);
      this.syncRootToCamera(
        this.itemPreviewRoot,
        this.itemPreviewBasePosition.x + swayX * 0.6,
        this.itemPreviewBasePosition.y + swayY * 0.6,
        this.itemPreviewBasePosition.z,
        -0.18 + swayY * 0.18,
        0.36 - swayX * 0.4,
        0.02 + swayX * 0.25,
        this.itemPreviewScale,
      );
    } else {
      this.currentPreviewItemId = null;
    }

    this.castKick += (0 - this.castKick) * Math.min(1, dt * 12);
    if (!showTome && !showItemPreview) {
      return;
    }

    const pulse = 1 + Math.sin(this.time * 6.8) * 0.08 + this.castKick * 0.18;

    if (showTome) {
      // Only the selected tome's group is visible; the others stay hidden.
      this.orbGroup.visible = itemId === 'tome_fireball';
      this.frostRingGroup.visible = itemId === 'tome_frost_nova';
      this.poisonPodGroup.visible = itemId === 'tome_poison_seed';
      if (this.palmMesh) {
        this.palmMesh.visible = itemId === 'tome_fireball';
      }
      if (this.tomeBookMesh) {
        this.tomeBookMesh.visible = itemId === 'tome_fireball';
      }

      this.syncRootToCamera(
        this.viewModelRoot,
        0.31 + swayX,
        -0.24 + swayY + this.castKick * 0.06,
        -0.42 + this.castKick * 0.1,
        -0.16 + this.castKick * 0.22,
        -0.42 - this.castKick * 0.12,
        0.18 - this.castKick * 0.18,
        1,
      );
      this.orbGroup.scale.setScalar(pulse);
      this.ringGroup.rotation.x += dt * 1.4;
      this.ringGroup.rotation.y -= dt * 2.8;
      this.ringGroup.rotation.z += dt * 1.9;
      this.frostRingGroup.rotation.z += dt * 2.2;
      this.frostRingGroup.scale.setScalar(1 + Math.sin(this.time * 4) * 0.05);
      this.poisonPodGroup.scale.setScalar(pulse);
      this.poisonPodGroup.rotation.y += dt * 1.6;
    }
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      visible: this.viewModelRoot.visible,
      previewVisible: this.itemPreviewRoot.visible,
      castKick: this.castKick,
      // Whether the WORLD scene exists yet. The preview is drawn in the
      // first-person layer and does not need it, so this is reported rather
      // than waited on — it is what separates "the world has not booted yet"
      // from "nothing is in hand", which look identical on screen.
      worldSceneReady: this.getScene() !== null,
      layerOccupied: isViewModelLayerOccupied(),
    };
  }

  private buildFireballViewModel(): void {
    // ── Tome book base ──
    const book = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.022, 0.10),
      new THREE.MeshPhongMaterial({
        color: 0x2a1a10,
        emissive: 0x110a05,
        emissiveIntensity: 0.3,
        flatShading: true,
      }),
    );
    book.position.set(0.07, -0.155, 0.055);
    book.rotation.set(-0.18, 0.10, 0.02);
    this.tomeBookMesh = book;

    // ── Fireball hovering above the book ──
    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.07, 1),
      new THREE.MeshPhongMaterial({
        color: 0xff6a24,
        emissive: 0xffb347,
        emissiveIntensity: 2.6,
        flatShading: true,
      }),
    );
    core.position.set(0, 0.135, 0); // hovers above the open book
    this.orbGroup.add(core);
    // position the orb group so the fireball sits just above the book pages
    this.orbGroup.position.set(0, 0.09, 0);

    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(0.14, 12, 12),
      new THREE.MeshBasicMaterial({
        color: 0xffcf7a,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      }),
    );
    this.orbGroup.add(glow);

    const ringA = new THREE.Mesh(
      new THREE.TorusGeometry(0.12, 0.014, 6, 16),
      new THREE.MeshBasicMaterial({
        color: 0xffb347,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
      }),
    );
    ringA.rotation.x = Math.PI * 0.5;
    this.ringGroup.add(ringA);

    const ringB = ringA.clone();
    ringB.rotation.y = Math.PI * 0.5;
    this.ringGroup.add(ringB);

    const palm = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.24, 0.12),
      new THREE.MeshPhongMaterial({
        color: 0x3f271f,
        emissive: 0x110804,
        emissiveIntensity: 0.2,
        flatShading: true,
      }),
    );
    palm.position.set(0.06, -0.18, 0.04);
    palm.rotation.z = -0.35;

    this.palmMesh = palm;
    this.viewModelRoot.add(book);
    this.viewModelRoot.add(this.orbGroup);
    this.viewModelRoot.add(this.ringGroup);
    this.viewModelRoot.add(this.frostRingGroup);
    this.viewModelRoot.add(this.poisonPodGroup);
    this.viewModelRoot.add(palm);
  }

  /** Frost nova viewmodel: an ice ring that spins around the palm. */
  private buildFrostNovaViewModel(): void {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.16, 0.016, 8, 24),
      new THREE.MeshBasicMaterial({
        color: 0x8ee6ff,
        transparent: true,
        opacity: 0.6,
        depthWrite: false,
      }),
    );
    ring.rotation.x = Math.PI * 0.5;
    this.frostRingGroup.add(ring);

    const ringB = ring.clone();
    ringB.rotation.z = Math.PI * 0.5;
    this.frostRingGroup.add(ringB);

    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.07, 1),
      new THREE.MeshPhongMaterial({
        color: 0x2fb3ff,
        emissive: 0x7fd4ff,
        emissiveIntensity: 2.0,
        flatShading: true,
      }),
    );
    core.position.set(0, -0.02, 0);
    this.frostRingGroup.add(core);
  }

  /** Poison seed viewmodel: a green pod with a pulsing seed at the centre. */
  private buildPoisonSeedViewModel(): void {
    const pod = new THREE.Mesh(
      new THREE.CylinderGeometry(0.07, 0.07, 0.26, 10),
      new THREE.MeshPhongMaterial({
        color: 0x4a8f4a,
        emissive: 0x7fd47f,
        emissiveIntensity: 1.8,
        flatShading: true,
      }),
    );
    pod.rotation.z = Math.PI * 0.5;
    this.poisonPodGroup.add(pod);

    const seed = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.05, 1),
      new THREE.MeshBasicMaterial({
        color: 0xb3ff9d,
        transparent: true,
        opacity: 0.9,
      }),
    );
    seed.position.set(0, 0, 0);
    this.poisonPodGroup.add(seed);
  }

  private updateItemPreview(itemId: string): void {
    if (this.currentPreviewItemId === itemId) {
      return;
    }
    this.currentPreviewItemId = itemId;
    this.itemPreviewRoot.clear();
    this.itemPreviewRoot.add(this.createItemPreviewModel(itemId));
  }

  private createItemPreviewModel(itemId: string): THREE.Group {
    const group = new THREE.Group();
    const previewItemId = itemId.startsWith('weapon_') ? itemId.slice('weapon_'.length) : itemId;
    const texture = getGeneratedItemTexture(itemId);
    const backdrop = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 0.22, 0.018),
      this.createPreviewMaterial({
        color: 0x0f3a31,
        opacity: 0.28,
        transparent: true,
      }),
    );
    backdrop.position.set(0, 0, -0.14);
    group.add(backdrop);

    const base = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.16, 0.16),
      this.createPreviewMaterial({
        color: 0xcdeee5,
        map: texture,
      }),
    );
    group.add(base);

    let detail: THREE.Mesh;
    switch (previewItemId) {
      case 'debug_fireball':
        detail = new THREE.Mesh(
          new THREE.IcosahedronGeometry(0.08, 0),
          this.createPreviewMaterial({ color: 0xff9548 }),
        );
        detail.position.set(0, 0.14, 0);
        break;
      case 'macuahuitl':
        detail = new THREE.Mesh(
          new THREE.BoxGeometry(0.05, 0.16, 0.42),
          this.createPreviewMaterial({ color: 0x7b5a2f }),
        );
        detail.position.set(0, 0.05, 0.02);
        const obsidianEdge = new THREE.Mesh(
          new THREE.BoxGeometry(0.02, 0.14, 0.34),
          this.createPreviewMaterial({ color: 0x6de2d2 }),
        );
        obsidianEdge.position.set(0.035, 0.08, 0.02);
        group.add(obsidianEdge);
        break;
      case 'flareGun':
        detail = new THREE.Mesh(
          new THREE.BoxGeometry(0.13, 0.07, 0.24),
          this.createPreviewMaterial({ color: 0xff8e45 }),
        );
        detail.position.set(0, 0.05, 0.01);
        break;
      case 'health_potion_sm':
        detail = new THREE.Mesh(
          new THREE.CylinderGeometry(0.055, 0.05, 0.16, 10),
          this.createPreviewMaterial({ color: 0xff6c8d }),
        );
        detail.position.set(0, 0.03, 0.02);
        break;
      case 'poisonBlowgun':
        detail = new THREE.Mesh(
          new THREE.CylinderGeometry(0.018, 0.018, 0.44, 12),
          this.createPreviewMaterial({ color: 0x6ab46e }),
        );
        detail.rotation.set(0, 0, Math.PI * 0.5);
        detail.position.set(0, 0.06, 0.02);
        break;
      case 'spiritSwarmStaff':
        detail = new THREE.Mesh(
          new THREE.CylinderGeometry(0.024, 0.03, 0.42, 12),
          this.createPreviewMaterial({ color: 0xe6d07b }),
        );
        detail.rotation.set(0.2, 0, -0.22);
        detail.position.set(0, 0.05, 0.02);
        const spiritHead = new THREE.Mesh(
          new THREE.SphereGeometry(0.065, 10, 10),
          this.createPreviewMaterial({ color: 0x9de7df }),
        );
        spiritHead.position.set(0.02, 0.17, 0.04);
        group.add(spiritHead);
        break;
      case 'health_pack':
      case 'health_small':
      case 'stim_pack':
        detail = new THREE.Mesh(
          new THREE.BoxGeometry(0.12, 0.12, 0.03),
          this.createPreviewMaterial({ color: 0xffffff }),
        );
        detail.position.set(0, 0, 0.105);
        break;
      case 'ammo_9mm':
        detail = new THREE.Mesh(
          new THREE.CylinderGeometry(0.035, 0.035, 0.16, 10),
          this.createPreviewMaterial({ color: 0xe1b46a }),
        );
        detail.rotation.set(Math.PI * 0.5, 0, 0);
        detail.position.set(0, 0.06, 0);
        break;
      case 'weapon_pistol':
        detail = new THREE.Mesh(
          new THREE.BoxGeometry(0.12, 0.06, 0.24),
          this.createPreviewMaterial({ color: 0xb8c6dc }),
        );
        detail.position.set(0, 0.06, 0.0);
        const barrel = new THREE.Mesh(
          new THREE.BoxGeometry(0.05, 0.04, 0.18),
          this.createPreviewMaterial({ color: 0x6c6f78 }),
        );
        barrel.position.set(0, 0.04, 0.16);
        group.add(barrel);
        break;
      case 'weapon_knife':
        detail = new THREE.Mesh(
          new THREE.BoxGeometry(0.02, 0.06, 0.2),
          this.createPreviewMaterial({ color: 0xc5c6c7 }),
        );
        detail.position.set(0, 0.08, 0.0);
        const handle = new THREE.Mesh(
          new THREE.BoxGeometry(0.04, 0.04, 0.08),
          this.createPreviewMaterial({ color: 0x5a4532 }),
        );
        handle.position.set(0, 0.01, -0.08);
        group.add(handle);
        break;
      case 'physgun_tool':
        detail = new THREE.Mesh(
          new THREE.CylinderGeometry(0.03, 0.03, 0.18, 10),
          this.createPreviewMaterial({ color: 0x7aa8ff }),
        );
        detail.rotation.set(Math.PI * 0.15, 0, 0);
        detail.position.set(0, 0.04, 0);
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(0.09, 0.01, 8, 18),
          this.createPreviewMaterial({ color: 0x4a73d9, transparent: true, opacity: 0.85 }),
        );
        ring.rotation.set(Math.PI * 0.5, 0, 0);
        ring.position.set(0, 0.08, 0);
        group.add(ring);
        break;
      default:
        detail = new THREE.Mesh(
          new THREE.SphereGeometry(0.075, 10, 10),
          this.createPreviewMaterial({ color: 0x7fe1d7 }),
        );
        detail.position.set(0, 0.1, 0);
        break;
    }
    group.add(detail);
    group.rotation.set(-0.2, 0.5, 0);
    group.traverse((node) => {
      if (!(node as THREE.Mesh).isMesh) {
        return;
      }

      const mesh = node as THREE.Mesh;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        // Depth ON. The preview is drawn in its own pass from an empty depth
        // buffer, so the backdrop and the base cube sort themselves instead of
        // painting each other over in construction order — which is what
        // `depthTest: false` used to do here. `transparent` is left exactly as
        // the material authored it: the backdrop and the ring are deliberately
        // semi-transparent and must stay that way.
        m.depthTest = true;
        m.depthWrite = true;
        m.toneMapped = false;
      }
      mesh.renderOrder = 999;
    });
    return group;
  }

  private createPreviewMaterial(options: {
    color: number;
    map?: THREE.Texture | null;
    transparent?: boolean;
    opacity?: number;
  }): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({
      color: options.color,
      map: options.map ?? null,
      transparent: options.transparent ?? (typeof options.opacity === 'number' && options.opacity < 1),
      opacity: options.opacity ?? 1,
    });
  }

  private mountToScene(): void {
    if (this.viewModelRoot.parent !== viewModelScene) {
      addToViewModelLayer(this.viewModelRoot);
    }
    if (this.itemPreviewRoot.parent !== viewModelScene) {
      addToViewModelLayer(this.itemPreviewRoot);
    }
  }

  private syncRootToCamera(
    root: THREE.Group,
    offsetX: number,
    offsetY: number,
    offsetZ: number,
    rotX: number,
    rotY: number,
    rotZ: number,
    scale: number,
  ): void {
    const camera = this.getCamera();
    if (!camera) {
      return;
    }

    this.tempPosition.set(offsetX, offsetY, offsetZ);
    camera.localToWorld(this.tempPosition);
    root.position.copy(this.tempPosition);

    this.tempEuler.set(rotX, rotY, rotZ);
    this.tempLocalQuaternion.setFromEuler(this.tempEuler);
    this.tempQuaternion.copy(camera.quaternion).multiply(this.tempLocalQuaternion);
    root.quaternion.copy(this.tempQuaternion);
    root.scale.setScalar(scale);
  }
}
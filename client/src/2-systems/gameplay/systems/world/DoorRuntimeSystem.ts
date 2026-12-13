import * as THREE from 'three';
import {
  gameBus,
  type Entity,
  type SystemCapabilities,
  type SystemContext,
} from '@engine/1-kernel/core/public-api';
import type { InteractableComponent } from '../components/InteractableComponent';

interface EntityManagerAdapter {
  getEntity(entityId: string): Entity | undefined;
  getEntities(): Entity[];
  onEntityCreated(listener: (entity: Entity) => void): () => void;
  onEntityDestroyed(listener: (entity: Entity) => void): () => void;
  onEntityUpdated(listener: (entity: Entity) => void): () => void;
}

interface EntityRendererAdapter {
  getMeshForEntity?(entityId: string): THREE.Object3D | null | undefined;
}

interface PhysicsSystemAdapter {
  addBody?(entityId: string, config: unknown): unknown;
  removeBody?(entityId: string): void;
  getBody?(entityId: string): { position: { x: number; y: number; z: number } } | undefined;
}

type DoorMode = 'swing' | 'slide' | 'double_swing';

interface DoorPartBinding {
  obj: THREE.Object3D;
  basePos: THREE.Vector3;
  baseQuat: THREE.Quaternion;
}

interface DoorRuntimeRecord {
  entityId: string;
  mode: DoorMode;
  axis: 'x' | 'y' | 'z';
  open: boolean;
  target: number;
  progress: number;
  panel?: THREE.Object3D | null;
  leftPanel?: THREE.Object3D | null;
  rightPanel?: THREE.Object3D | null;
  basePanelPos?: THREE.Vector3;
  baseLeftPos?: THREE.Vector3;
  baseRightPos?: THREE.Vector3;
  basePanelQuat?: THREE.Quaternion;
  baseLeftQuat?: THREE.Quaternion;
  baseRightQuat?: THREE.Quaternion;
  panelParts: DoorPartBinding[];
  leftParts: DoorPartBinding[];
  rightParts: DoorPartBinding[];
  slideDistance: number;
  openAngle: number;
  openAngleRight: number;
  speed: number;
  autoCloseMs: number;
  openElapsedMs: number;
  toggleCollision: boolean;
  colliderBlocked: boolean | null;
  resolvedPanelNames: string;
  hinge?: THREE.Vector3;
  hingeRight?: THREE.Vector3;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.length > 0);
}

function readDoorConfig(ic: InteractableComponent) {
  const door = ic.door ?? {};
  const state = (ic.state && typeof ic.state === 'object') ? ic.state as Record<string, unknown> : undefined;
  const open = typeof door.open === 'boolean' ? door.open : (state?.open === true);
  const mode = (door.mode ?? 'swing') as DoorMode;
  const axis = (door.axis ?? 'y') as 'x' | 'y' | 'z';
  const hinge = door.hinge && typeof door.hinge === 'object'
    ? new THREE.Vector3(Number(door.hinge.x ?? 0), Number(door.hinge.y ?? 0), Number(door.hinge.z ?? 0))
    : undefined;
  const hingeRight = door.hingeRight && typeof door.hingeRight === 'object'
    ? new THREE.Vector3(Number(door.hingeRight.x ?? 0), Number(door.hingeRight.y ?? 0), Number(door.hingeRight.z ?? 0))
    : hinge ? hinge.clone() : undefined;
  return {
    open,
    mode,
    axis,
    panelName: door.panelName,
    leftPanelName: door.leftPanelName,
    rightPanelName: door.rightPanelName,
    panelParts: readStringArray(door.panelParts),
    leftParts: readStringArray(door.leftParts),
    rightParts: readStringArray(door.rightParts),
    hinge,
    hingeRight,
    openAngle: typeof door.openAngle === 'number' ? door.openAngle : (mode === 'swing' || mode === 'double_swing' ? Math.PI / 2 : 0),
    directional: door.directional === true,
    maxAngle: typeof door.maxAngle === 'number' ? door.maxAngle : undefined,
    openAngleRight: typeof door.openAngleRight === 'number' ? door.openAngleRight : -(typeof door.openAngle === 'number' ? door.openAngle : Math.PI / 2),
    slideDistance: typeof door.slideDistance === 'number' ? door.slideDistance : 1.5,
    speed: typeof door.speed === 'number' && Number.isFinite(door.speed) ? Math.max(0.1, door.speed) : 6,
    autoCloseMs: typeof door.autoCloseMs === 'number' && Number.isFinite(door.autoCloseMs) ? Math.max(0, door.autoCloseMs) : 0,
    toggleCollision: door.toggleCollision === true,
    frame: door.frame,
    promptClosed: door.promptClosed ?? 'Open',
    promptOpen: door.promptOpen ?? 'Close',
  };
}

function findNamed(root: THREE.Object3D, name: string | undefined): THREE.Object3D | null {
  if (!name) return null;
  let found: THREE.Object3D | null = null;
  root.traverse((obj) => {
    if (found) return;
    if (obj.name === name || obj.userData?.compositePartName === name) found = obj;
  });
  return found;
}

function normalizeDoorState(ic: InteractableComponent, cfg: ReturnType<typeof readDoorConfig>): void {
  ic.state = (ic.state && typeof ic.state === 'object') ? ic.state : {};
  (ic.state as Record<string, unknown>).open = cfg.open;
  ic.door = ic.door ?? {};
  ic.door.open = cfg.open;
  const locked = ic.door.locked === true || (ic.state as Record<string, unknown>).locked === true;
  if (locked) {
    ic.door.locked = true;
    (ic.state as Record<string, unknown>).locked = true;
  }
  const lockedPrompt = ic.door.lockedPrompt ?? 'Locked';
  if (!ic.prompt || ic.prompt === cfg.promptOpen || ic.prompt === cfg.promptClosed || ic.prompt === lockedPrompt) {
    ic.prompt = locked && !cfg.open ? lockedPrompt : (cfg.open ? cfg.promptOpen : cfg.promptClosed);
  }
}

export class DoorRuntimeSystem {
  private readonly entityManager: EntityManagerAdapter;
  private readonly entityRenderer: EntityRendererAdapter;
  private readonly physicsSystem: PhysicsSystemAdapter | null;
  private readonly getPlayerPosition?: () => { x: number; y: number; z: number } | null;
  private systemContext: SystemContext | null = null;
  private readonly records = new Map<string, DoorRuntimeRecord>();
  private readonly unsubscribers: Array<() => void> = [];
  // Preallocated scratch reused every frame by the directional-door branch in
  // update(); allocating a Vector3 per door per frame is the zero-allocation
  // gate's exact target.
  private readonly scratchPlayerLocal = new THREE.Vector3();

  constructor(config: {
    entityManager: EntityManagerAdapter;
    entityRenderer: EntityRendererAdapter;
    physicsSystem?: PhysicsSystemAdapter | null;
    getPlayerPosition?: () => { x: number; y: number; z: number } | null;
  }) {
    this.entityManager = config.entityManager;
    this.entityRenderer = config.entityRenderer;
    this.physicsSystem = config.physicsSystem ?? null;
    this.getPlayerPosition = config.getPlayerPosition;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.rebindAll();
    this.unsubscribers.push(this.entityManager.onEntityCreated((entity) => this.bindEntity(entity)));
    this.unsubscribers.push(this.entityManager.onEntityUpdated((entity) => this.bindEntity(entity)));
    this.unsubscribers.push(this.entityManager.onEntityDestroyed((entity) => this.records.delete(entity.id)));
    this.unsubscribers.push(gameBus.on('prefabCreated', () => this.rebindAll()));
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  update(dt: number): void {
    if (dt <= 0) return;
    for (const [entityId, record] of this.records) {
      const entity = this.entityManager.getEntity(entityId);
      if (!entity) {
        this.records.delete(entityId);
        continue;
      }
      const comp = entity.getComponent('interactable');
      const ic = comp?.data as InteractableComponent | undefined;
      if (!ic?.door) {
        this.records.delete(entityId);
        continue;
      }

      const cfg = readDoorConfig(ic);
      normalizeDoorState(ic, cfg);

      const resolvedNames = `${cfg.mode}|${cfg.panelName ?? ''}|${cfg.leftPanelName ?? ''}|${cfg.rightPanelName ?? ''}|${cfg.panelParts.join(',')}|${cfg.leftParts.join(',')}|${cfg.rightParts.join(',')}|${cfg.hinge ? `${cfg.hinge.x},${cfg.hinge.y},${cfg.hinge.z}` : ''}|${cfg.hingeRight ? `${cfg.hingeRight.x},${cfg.hingeRight.y},${cfg.hingeRight.z}` : ''}|${cfg.autoCloseMs}`;
      const wasOpen = record.open;
      record.open = cfg.open;
      record.target = cfg.open ? 1 : 0;
      record.mode = cfg.mode;
      record.axis = cfg.axis;
      record.openAngleRight = cfg.openAngleRight;
      record.slideDistance = cfg.slideDistance;
      record.speed = cfg.speed;
      record.autoCloseMs = cfg.autoCloseMs;
      record.toggleCollision = cfg.toggleCollision;
      if (!cfg.directional) record.openAngle = cfg.openAngle;
      record.hinge = cfg.hinge?.clone();
      record.hingeRight = cfg.hingeRight?.clone();

      if (wasOpen !== cfg.open) {
        record.openElapsedMs = 0;
        // Directional (push) door: pick the swing sign from the player's side so
        // it opens AWAY from them, to the maximal angle.
        if (cfg.open && cfg.directional) {
          const max = Number.isFinite(cfg.maxAngle)
            ? Math.abs(cfg.maxAngle as number)
            : (Math.abs(cfg.openAngle) || Math.PI / 2);
          const player = this.getPlayerPosition?.();
          const root = this.entityRenderer.getMeshForEntity?.(entity.id) ?? null;
          let sign = cfg.openAngle < 0 ? -1 : 1;
          if (player && root) {
            root.updateWorldMatrix(true, false);
            const local = root.worldToLocal(this.scratchPlayerLocal.set(player.x, player.y, player.z));
            // Left hinge (x<0): +angle swings the free edge toward -Z. Push away
            // from the player: player on +Z -> swing to -Z -> +angle.
            sign = local.z >= 0 ? 1 : -1;
          }
          record.openAngle = sign * max;
        }
        gameBus.emit('stateMutation', {
          source: 'doorRuntimeSystem',
          path: cfg.open ? 'interaction.door.opened' : 'interaction.door.closed',
          changedCount: 1,
        });
      } else if (!cfg.open) {
        record.openElapsedMs = 0;
      }

      if (cfg.open && cfg.autoCloseMs > 0 && record.progress >= 0.999) {
        record.openElapsedMs += dt * 1000;
        if (record.openElapsedMs >= cfg.autoCloseMs) {
          ic.door = ic.door ?? {};
          ic.door.open = false;
          ic.state = (ic.state && typeof ic.state === 'object') ? ic.state : {};
          (ic.state as Record<string, unknown>).open = false;
          ic.prompt = cfg.promptClosed;
          record.open = false;
          record.target = 0;
          record.openElapsedMs = 0;
        }
      }

      if (resolvedNames !== record.resolvedPanelNames || (!record.panel && !record.leftPanel && !record.rightPanel)) {
        // Config/targeting changed: rebind panels and snap to current open state. Bases are
        // only recaptured when the panel object itself changed (see attachPanels), so a
        // config tweak mid-swing re-poses from the original rest bases instead of
        // capturing the animated pose as a new rest.
        record.resolvedPanelNames = resolvedNames;
        record.progress = record.target;
        this.attachPanels(record, cfg, entityId);
      } else {
        this.attachPanels(record, cfg, entityId);
      }

      this.syncCollision(entity, record.open, cfg.toggleCollision, record);

      const step = 1 - Math.exp(-cfg.speed * dt);
      record.progress += (record.target - record.progress) * step;
      if (Math.abs(record.target - record.progress) < 0.001) record.progress = record.target;
      this.apply(record);
    }
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    let openCount = 0;
    for (const record of this.records.values()) {
      if (record.open) openCount += 1;
    }
    return {
      status: 'active',
      active: true,
      metrics: {
        trackedDoors: this.records.size,
        openDoors: openCount,
      },
    };
  }

  destroy(): void {
    for (const unsub of this.unsubscribers.splice(0)) unsub();
    this.records.clear();
  }

  private rebindAll(): void {
    for (const entity of this.entityManager.getEntities()) {
      this.bindEntity(entity);
    }
  }

  private bindEntity(entity: Entity): void {
    const comp = entity.getComponent('interactable');
    const ic = comp?.data as InteractableComponent | undefined;
    if (!ic?.door) {
      this.records.delete(entity.id);
      return;
    }
    const cfg = readDoorConfig(ic);
    normalizeDoorState(ic, cfg);

    let record = this.records.get(entity.id);
    const resolvedNames = `${cfg.mode}|${cfg.panelName ?? ''}|${cfg.leftPanelName ?? ''}|${cfg.rightPanelName ?? ''}|${cfg.panelParts.join(',')}|${cfg.leftParts.join(',')}|${cfg.rightParts.join(',')}|${cfg.hinge ? `${cfg.hinge.x},${cfg.hinge.y},${cfg.hinge.z}` : ''}|${cfg.hingeRight ? `${cfg.hingeRight.x},${cfg.hingeRight.y},${cfg.hingeRight.z}` : ''}|${cfg.autoCloseMs}`;
    if (!record) {
      record = {
        entityId: entity.id,
        mode: cfg.mode,
        axis: cfg.axis,
        open: cfg.open,
        target: cfg.open ? 1 : 0,
        progress: cfg.open ? 1 : 0,
        slideDistance: cfg.slideDistance,
        openAngle: cfg.openAngle,
        openAngleRight: cfg.openAngleRight,
        speed: cfg.speed,
        autoCloseMs: cfg.autoCloseMs,
        openElapsedMs: 0,
        toggleCollision: cfg.toggleCollision,
        colliderBlocked: null,
        resolvedPanelNames: resolvedNames,
        hinge: cfg.hinge?.clone(),
        hingeRight: cfg.hingeRight?.clone(),
        panelParts: [],
        leftParts: [],
        rightParts: [],
      };
      this.records.set(entity.id, record);
    } else {
      record.resolvedPanelNames = resolvedNames;
      record.hinge = cfg.hinge?.clone();
      record.hingeRight = cfg.hingeRight?.clone();
      record.autoCloseMs = cfg.autoCloseMs;
      record.panelParts = record.panelParts ?? [];
      record.leftParts = record.leftParts ?? [];
      record.rightParts = record.rightParts ?? [];
      record.openElapsedMs = record.openElapsedMs ?? 0;
    }

    this.attachPanels(record, cfg, entity.id);
    this.ensureFrame(entity, record, cfg);
    this.syncCollision(entity, cfg.open, cfg.toggleCollision, record);
    this.apply(record);
  }

  /**
   * Builds a STATIC frame (two posts + lintel) around the panel, as a sibling of
   * the panel under the entity root — so the panel swings inside it and the
   * frame never moves. Generated from the panel's measured bounds (root-local).
   */
  private ensureFrame(entity: Entity, record: DoorRuntimeRecord, cfg: ReturnType<typeof readDoorConfig>): void {
    const opts = cfg.frame;
    if (!opts || opts.enabled !== true) return;
    const root = this.entityRenderer.getMeshForEntity?.(entity.id) ?? null;
    const panel = record.panel;
    if (!root || !panel) return;
    if (root.getObjectByName('door_frame') || root.userData?.doorFrameBuilt === true) {
      root.userData.doorFrameBuilt = true;
      return;
    }
    root.updateWorldMatrix(true, true);
    panel.updateWorldMatrix(true, false);
    const box = new THREE.Box3().setFromObject(panel);
    if (box.isEmpty()) return;
    // Box3.applyMatrix4 mutates its receiver in place; run it on a clone so the
    // const `box` binding keeps its value (the half-in-place vector API trap).
    const localBox = box.clone().applyMatrix4(new THREE.Matrix4().copy(root.matrixWorld).invert());

    const t = Number.isFinite(opts.thickness) ? Math.max(0.02, opts.thickness as number) : 0.15;
    const m = Number.isFinite(opts.margin) ? Math.max(0, opts.margin as number) : 0.05;
    const min = localBox.min.clone().addScalar(-m);
    const max = localBox.max.clone().addScalar(m);
    const w = max.x - min.x;
    const h = max.y - min.y;
    const d = max.z - min.z;
    const cx = (min.x + max.x) / 2;
    const cz = (min.z + max.z) / 2;

    const material = new THREE.MeshLambertMaterial({ color: opts.color ?? 0x6b6b6b, flatShading: true });
    const group = new THREE.Group();
    group.name = 'door_frame';
    group.userData.doorFrame = true;
    const post = (x: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(t, h + t, d + t), material);
      mesh.position.set(x, min.y + (h + t) / 2, cz);
      return mesh;
    };
    group.add(post(min.x - t / 2), post(max.x + t / 2));
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(w + 2 * t, t, d + t), material);
    lintel.position.set(cx, max.y + t / 2, cz);
    group.add(lintel);
    root.add(group);
    root.userData.doorFrameBuilt = true;
  }

  /**
   * Resolve panel objects and capture their REST bases.
   *
   * Bases are captured ONLY when the panel object identity changes (first
   * bind, or a rebuilt mesh after an async model swap). The previous
   * `force` recapture ran from `bindEntity` on every `onEntityUpdated` —
   * i.e. mid-swing — so each physics/transform sync rebased the swing on
   * the panel's current animated pose and the angle accumulated without
   * bound: doors spun forever instead of opening once. Rest bases are a
   * property of the panel object, not of the moment we happen to bind.
   */
  private attachPanels(record: DoorRuntimeRecord, cfg: ReturnType<typeof readDoorConfig>, entityId: string): void {
    const root = this.entityRenderer.getMeshForEntity?.(entityId) ?? null;
    if (!root) return;

    const resolvePartBindings = (names: string[], exclude?: THREE.Object3D | null): DoorPartBinding[] => {
      const bindings: DoorPartBinding[] = [];
      const seen = new Set<THREE.Object3D>();
      if (exclude) seen.add(exclude);
      for (const name of names) {
        const obj = findNamed(root, name);
        if (!obj || seen.has(obj)) continue;
        seen.add(obj);
        bindings.push({ obj, basePos: obj.position.clone(), baseQuat: obj.quaternion.clone() });
      }
      return bindings;
    };

    if (cfg.mode === 'double_swing') {
      const left = findNamed(root, cfg.leftPanelName) ?? findNamed(root, 'door_left') ?? findNamed(root, 'left_panel');
      const right = findNamed(root, cfg.rightPanelName) ?? findNamed(root, 'door_right') ?? findNamed(root, 'right_panel');
      if (left && (record.leftPanel !== left || !record.baseLeftPos || !record.baseLeftQuat)) {
        record.leftPanel = left;
        record.baseLeftPos = left.position.clone();
        record.baseLeftQuat = left.quaternion.clone();
      }
      if (right && (record.rightPanel !== right || !record.baseRightPos || !record.baseRightQuat)) {
        record.rightPanel = right;
        record.baseRightPos = right.position.clone();
        record.baseRightQuat = right.quaternion.clone();
      }
      record.leftParts = resolvePartBindings(cfg.leftParts, left);
      record.rightParts = resolvePartBindings(cfg.rightParts, right);
      return;
    }

    const panel = findNamed(root, cfg.panelName) ?? findNamed(root, 'door_panel') ?? findNamed(root, 'panel') ?? root;
    if (panel && (record.panel !== panel || !record.basePanelPos || !record.basePanelQuat)) {
      record.panel = panel;
      record.basePanelPos = panel.position.clone();
      record.basePanelQuat = panel.quaternion.clone();
    }
    record.panelParts = resolvePartBindings(cfg.panelParts, panel);
  }

  private syncCollision(entity: Entity, open: boolean, toggleCollision: boolean, record: DoorRuntimeRecord): void {
    if (!this.physicsSystem) return;

    const collider = entity.getComponent('collider')?.data as Record<string, unknown> | undefined;
    if (!collider) {
      record.colliderBlocked = null;
      return;
    }

    // If toggleCollision is disabled, ensure the door remains physically blocked by default.
    if (!toggleCollision) {
      if (record.colliderBlocked !== true) {
        this.physicsSystem.removeBody?.(entity.id);
        this.physicsSystem.addBody?.(entity.id, collider);
        const body = this.physicsSystem.getBody?.(entity.id);
        const transform = entity.getComponent('transform')?.data as { position?: { x?: number; y?: number; z?: number } } | undefined;
        const pos = transform?.position;
        if (body && pos) {
          body.position.x = Number(pos.x ?? body.position.x);
          body.position.y = Number(pos.y ?? body.position.y);
          body.position.z = Number(pos.z ?? body.position.z);
        }
        record.colliderBlocked = true;
      }
      return;
    }

    const blocked = !open;
    if (record.colliderBlocked === blocked) return;

    if (blocked) {
      // Remove before add to avoid duplicate/stale body registration when toggling repeatedly.
      this.physicsSystem.removeBody?.(entity.id);
      this.physicsSystem.addBody?.(entity.id, collider);
      const body = this.physicsSystem.getBody?.(entity.id);
      const transform = entity.getComponent('transform')?.data as { position?: { x?: number; y?: number; z?: number } } | undefined;
      const pos = transform?.position;
      if (body && pos) {
        body.position.x = Number(pos.x ?? body.position.x);
        body.position.y = Number(pos.y ?? body.position.y);
        body.position.z = Number(pos.z ?? body.position.z);
      }
    } else {
      this.physicsSystem.removeBody?.(entity.id);
    }
    record.colliderBlocked = blocked;
  }

  private apply(record: DoorRuntimeRecord): void {
    const t = THREE.MathUtils.clamp(record.progress, 0, 1);
    const axis = new THREE.Vector3(
      record.axis === 'x' ? 1 : 0,
      record.axis === 'y' ? 1 : 0,
      record.axis === 'z' ? 1 : 0,
    );

    if (record.mode === 'double_swing') {
      if (record.leftPanel && record.baseLeftPos && record.baseLeftQuat) {
        this.applySwing(record.leftPanel, record.baseLeftPos, record.baseLeftQuat, axis, record.openAngle * t, record.hinge);
      }
      for (const part of record.leftParts ?? []) {
        this.applySwing(part.obj, part.basePos, part.baseQuat, axis, record.openAngle * t, record.hinge);
      }
      if (record.rightPanel && record.baseRightPos && record.baseRightQuat) {
        this.applySwing(record.rightPanel, record.baseRightPos, record.baseRightQuat, axis, record.openAngleRight * t, record.hingeRight ?? record.hinge);
      }
      for (const part of record.rightParts ?? []) {
        this.applySwing(part.obj, part.basePos, part.baseQuat, axis, record.openAngleRight * t, record.hingeRight ?? record.hinge);
      }
      return;
    }

    if (!record.panel) return;

    if (record.mode === 'slide') {
      if (!record.basePanelPos || !record.basePanelQuat) return;
      this.applySlide(record.panel, record.basePanelPos, record.basePanelQuat, record.axis, record.slideDistance * t);
      for (const part of record.panelParts ?? []) {
        this.applySlide(part.obj, part.basePos, part.baseQuat, record.axis, record.slideDistance * t);
      }
      return;
    }

    // swing
    if (!record.basePanelPos || !record.basePanelQuat) return;
    this.applySwing(record.panel, record.basePanelPos, record.basePanelQuat, axis, record.openAngle * t, record.hinge);
    for (const part of record.panelParts ?? []) {
      this.applySwing(part.obj, part.basePos, part.baseQuat, axis, record.openAngle * t, record.hinge);
    }
  }

  private applySlide(
    obj: THREE.Object3D,
    basePos: THREE.Vector3,
    baseQuat: THREE.Quaternion,
    axis: 'x' | 'y' | 'z',
    delta: number,
  ): void {
    const p = basePos.clone();
    (p as any)[axis] = (p as any)[axis] + delta;
    obj.position.copy(p);
    obj.quaternion.copy(baseQuat);
  }

  private applySwing(
    panel: THREE.Object3D,
    basePos: THREE.Vector3,
    baseQuat: THREE.Quaternion,
    axis: THREE.Vector3,
    angle: number,
    hinge?: THREE.Vector3,
  ): void {
    const q = new THREE.Quaternion().setFromAxisAngle(axis, angle);
    panel.quaternion.copy(baseQuat).premultiply(q);
    if (hinge) {
      // Rotate base position around hinge point in panel local space (relative to parent).
      const offset = basePos.clone().sub(hinge).applyQuaternion(q);
      panel.position.copy(hinge.clone().add(offset));
    } else {
      panel.position.copy(basePos);
    }
  }
}


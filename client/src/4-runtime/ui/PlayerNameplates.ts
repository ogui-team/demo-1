import * as THREE from 'three';
import { CHAT_LOCAL_RANGE_M } from '@shared/contracts';

export interface PlayerNameplateTarget {
  readonly playerId: string;
  readonly name: string;
  readonly dead: boolean;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly headHeight: number;
  readonly status?: string;
}

export interface PlayerNameplatesConfig {
  readonly getScene: () => THREE.Scene;
  readonly getCamera: () => THREE.PerspectiveCamera | null;
  readonly forEachPlayer: (visit: (player: PlayerNameplateTarget) => void) => void;
}

interface PlateState {
  playerId: string;
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  texture: THREE.CanvasTexture;
  name: string;
  dead: boolean;
  status: string | undefined;
  paints: number;
  visible: boolean;
  active: boolean;
}

const NAMEPLATE_GROUP_NAME = 'PlayerNameplates';

export class PlayerNameplates {
  private readonly scene: () => THREE.Scene;
  private readonly camera: () => THREE.PerspectiveCamera | null;
  private readonly forEachPlayer: (visit: (player: PlayerNameplateTarget) => void) => void;

  private readonly group: THREE.Group;
  private readonly plates = new Map<string, PlateState>();
  private readonly freePool: PlateState[] = [];

  private cameraResolvedLastFrame = false;
  private rendered = 0;
  private tallyNameless = 0;
  private tallyTooFar = 0;

  constructor(config: PlayerNameplatesConfig) {
    this.scene = config.getScene;
    this.camera = config.getCamera;
    this.forEachPlayer = config.forEachPlayer;

    this.group = new THREE.Group();
    this.group.name = NAMEPLATE_GROUP_NAME;
    this.scene().add(this.group);
  }

  update(): void {
    const cam = this.camera();
    this.cameraResolvedLastFrame = cam !== null;
    if (!cam) {
      this.rendered = 0;
      for (const plate of this.plates.values()) {
        plate.sprite.visible = false;
        plate.active = false;
      }
      return;
    }

    const camPos = cam.position;
    const camMatrixWorld = cam.matrixWorld;
    const camForward = new THREE.Vector3(0, 0, -1)
      .applyQuaternion(cam.quaternion)
      .normalize();

    const offered = new Set<string>();
    let tooFar = 0;

    this.forEachPlayer((player) => {
      offered.add(player.playerId);

      const dx = player.position.x - camPos.x;
      const dz = player.position.z - camPos.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > CHAT_LOCAL_RANGE_M * CHAT_LOCAL_RANGE_M) {
        tooFar += 1;
        const existing = this.plates.get(player.playerId);
        if (existing) {
          existing.sprite.visible = false;
          existing.active = false;
          this.releasePlate(existing);
        }
        return;
      }

      const name = player.name.trim();
      if (name === '') {
        this.tallyNameless += 1;
        const existing = this.plates.get(player.playerId);
        if (existing) {
          existing.sprite.visible = false;
          existing.active = false;
          this.releasePlate(existing);
        }
        return;
      }

      const anchorY = player.position.y + player.headHeight;
      const plate = this.getOrCreatePlate(player.playerId);
      plate.visible = true;
      plate.active = true;

      const status = player.status?.trim();
      const contentKey = `${name}|${player.dead}|${status ?? ''}`;
      if (plate.name !== name || plate.dead !== player.dead || plate.status !== status) {
        plate.name = name;
        plate.dead = player.dead;
        plate.status = status;
        this.renderPlate(plate, name, status);
        plate.paints += 1;
      }

      plate.sprite.position.set(player.position.x, anchorY, player.position.z);
      plate.sprite.visible = true;
      this.rendered += 1;
    });

    for (const [playerId, plate] of this.plates.entries()) {
      if (!offered.has(playerId)) {
        plate.sprite.visible = false;
        plate.active = false;
        this.releasePlate(plate);
      }
    }

    this.tallyTooFar = tooFar;
  }

  private getOrCreatePlate(playerId: string): PlateState {
    const existing = this.plates.get(playerId);
    if (existing) return existing;

    let plate: PlateState | null = null;
    while (this.freePool.length > 0) {
      const candidate = this.freePool.pop()!;
      if (!this.plates.has(candidate.playerId)) {
        plate = candidate;
        break;
      }
    }

    if (!plate) {
      plate = this.createPlate(playerId);
    }

    plate.playerId = playerId;
    plate.active = true;
    this.plates.set(playerId, plate);
    return plate;
  }

  private releasePlate(plate: PlateState): void {
    plate.sprite.visible = false;
    plate.active = false;
    this.plates.delete(plate.playerId);
    this.freePool.push(plate);
  }

  private createPlate(playerId: string): PlateState {
    const texture = this.createTexture('', '');
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(material);
    sprite.name = `nameplate_${playerId}`;
    sprite.visible = false;
    this.group.add(sprite);

    return {
      playerId,
      sprite,
      material,
      texture,
      name: '',
      dead: false,
      status: undefined,
      paints: 0,
      visible: false,
      active: true,
    };
  }

  private createTexture(name: string, status: string | undefined): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
      ctx.fillRect(0, 0, 512, 128);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 28px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(name, 256, 64);
      if (status) {
        ctx.fillStyle = '#a0d0ff';
        ctx.font = '18px sans-serif';
        ctx.fillText(status, 256, 96);
      }
    }
    return new THREE.CanvasTexture(canvas);
  }

  private renderPlate(plate: PlateState, name: string, status: string | undefined): void {
    plate.texture.dispose();
    plate.texture = this.createTexture(name, status);
    plate.material.map = plate.texture;
    plate.material.needsUpdate = true;
  }

  getDebugState(): {
    plates: Array<{ playerId: string; name: string; dead: boolean; status?: string; paints: number; visible: boolean }>;
    tally: { nameless: number; tooFar: number };
    cameraResolvedLastFrame: boolean;
    rendered: number;
    totalSlots: number;
    liveSlots: number;
    freeSlots: number;
  } {
    let totalSlots = 0;
    let liveSlots = 0;

    const plates: Array<{ playerId: string; name: string; dead: boolean; status?: string; paints: number; visible: boolean }> = [];

    for (const plate of this.plates.values()) {
      const entry = {
        playerId: plate.playerId,
        name: plate.name,
        dead: plate.dead,
        status: plate.status,
        paints: plate.paints,
        visible: plate.sprite.visible,
      };
      plates.push(entry);

      if (plate.active) {
        liveSlots += 1;
        totalSlots += 1;
      }
    }

    return {
      plates,
      tally: { nameless: this.tallyNameless, tooFar: this.tallyTooFar },
      cameraResolvedLastFrame: this.cameraResolvedLastFrame,
      rendered: this.rendered,
      totalSlots,
      liveSlots,
      freeSlots: this.freePool.length,
    };
  }

  dispose(): void {
    for (const plate of this.plates.values()) {
      plate.texture.dispose();
      plate.material.dispose();
    }
    this.plates.clear();
    this.freePool.length = 0;

    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]);
    }
    this.scene().remove(this.group);
  }
}

import type { ChatMessage } from '@shared/contracts';
import * as THREE from 'three';

export interface ChatBubbleAnchor {
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly headHeight: number;
}

export interface ChatBubblesConfig {
  readonly getScene: () => THREE.Scene;
  readonly getCamera: () => THREE.PerspectiveCamera;
  readonly getPlayerAnchor: (playerId: string) => ChatBubbleAnchor | null;
}

interface BubbleState {
  playerId: string;
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  texture: THREE.CanvasTexture;
  messageId: string;
  text: string;
  shownAtMs: number;
  paints: number;
  visible: boolean;
  active: boolean;
}

const CHATBUBBLE_GROUP_NAME = 'ChatBubbles';
const BUBBLE_LIFETIME_MS = 6000;

export class ChatBubbles {
  private readonly scene: () => THREE.Scene;
  private readonly camera: () => THREE.PerspectiveCamera;
  private readonly getPlayerAnchor: (playerId: string) => ChatBubbleAnchor | null;

  private readonly group: THREE.Group;
  private readonly bubbles = new Map<string, BubbleState>();
  private readonly freePool: BubbleState[] = [];

  private tallyGlobal = 0;
  private tallyNoSender = 0;
  private tallyNoAnchor = 0;

  constructor(config: ChatBubblesConfig) {
    this.scene = config.getScene;
    this.camera = config.getCamera;
    this.getPlayerAnchor = config.getPlayerAnchor;

    this.group = new THREE.Group();
    this.group.name = CHATBUBBLE_GROUP_NAME;
    this.scene().add(this.group);
  }

  showMessage(message: ChatMessage): void {
    if (message.channel !== 'local') {
      this.tallyGlobal += 1;
      return;
    }
    if (!message.senderId) {
      this.tallyNoSender += 1;
      return;
    }

    const anchor = this.getPlayerAnchor(message.senderId);
    if (!anchor) {
      this.tallyNoAnchor += 1;
      return;
    }

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();

    let bubble = this.bubbles.get(message.senderId);
    if (!bubble) {
      bubble = this.getOrCreateBubble(message.senderId);
    }

    bubble.messageId = message.id;
    bubble.text = message.text;
    bubble.shownAtMs = now;
    bubble.paints += 1;
    bubble.visible = true;
    bubble.active = true;

    const anchorY = anchor.position.y + anchor.headHeight + 0.62;
    bubble.sprite.position.set(anchor.position.x, anchorY, anchor.position.z);
    this.renderBubble(bubble, message.text);
  }

  update(): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();

    for (const bubble of this.bubbles.values()) {
      if (!bubble.active) continue;

      if (now - bubble.shownAtMs > BUBBLE_LIFETIME_MS) {
        bubble.sprite.visible = false;
        bubble.active = false;
        this.freePool.push(bubble);
        this.bubbles.delete(bubble.playerId);
        continue;
      }

      const anchor = this.getPlayerAnchor(bubble.playerId);
      if (!anchor) {
        bubble.sprite.visible = false;
        bubble.active = false;
        continue;
      }

      const anchorY = anchor.position.y + anchor.headHeight + 0.62;
      bubble.sprite.position.set(anchor.position.x, anchorY, bubble.sprite.position.z);
      bubble.sprite.visible = true;
    }
  }

  private getOrCreateBubble(playerId: string): BubbleState {
    let bubble: BubbleState | null = null;
    while (this.freePool.length > 0) {
      const candidate = this.freePool.pop()!;
      if (!this.bubbles.has(candidate.playerId)) {
        bubble = candidate;
        break;
      }
    }

    if (!bubble) {
      bubble = this.createBubble(playerId);
    }

    bubble.playerId = playerId;
    bubble.active = true;
    this.bubbles.set(playerId, bubble);
    return bubble;
  }

  private createBubble(playerId: string): BubbleState {
    const texture = this.createTexture('');
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(material);
    sprite.name = `chatbubble_${playerId}`;
    sprite.visible = false;
    this.group.add(sprite);

    return {
      playerId,
      sprite,
      material,
      texture,
      messageId: '',
      text: '',
      shownAtMs: 0,
      paints: 0,
      visible: false,
      active: true,
    };
  }

  private createTexture(text: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 160;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.fillRect(0, 0, 512, 160);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 26px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 256, 80);
    }
    return new THREE.CanvasTexture(canvas);
  }

  private renderBubble(bubble: BubbleState, text: string): void {
    bubble.texture.dispose();
    bubble.texture = this.createTexture(text);
    bubble.material.map = bubble.texture;
    bubble.material.needsUpdate = true;
  }

  getDebugState(): {
    tally: { global: number; noSender: number; noAnchor: number };
    bubbles: Array<{ paints: number }>;
    total: number;
  } {
    let active = 0;
    for (const b of this.bubbles.values()) if (b.active) active += 1;
    return {
      tally: { global: this.tallyGlobal, noSender: this.tallyNoSender, noAnchor: this.tallyNoAnchor },
      bubbles: [...this.bubbles.values()].map((b) => ({ paints: b.paints })),
      total: active,
    };
  }

  dispose(): void {
    for (const bubble of this.bubbles.values()) {
      bubble.texture.dispose();
      bubble.material.dispose();
    }
    this.bubbles.clear();
    this.freePool.length = 0;

    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]);
    }
    this.scene().remove(this.group);
  }
}

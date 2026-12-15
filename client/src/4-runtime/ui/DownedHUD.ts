/**
 * DownedHUD — the downed/revive face of the frontier HUD.
 *
 * Two surfaces, both driven entirely by server-authoritative life state
 * (read through ports; this file owns no game rules):
 *
 *   - LOCAL DOWNED: countdown to bleedout, who is reviving you + channel
 *     progress, and the hold-to-give-up prompt. [X] held for 2 s sends
 *     GIVE_UP_RESPAWN (the server resolves it, same as bleedout).
 *   - REVIVE PROMPT: a downed teammate within 3 m shows
 *     "[E] Hold to Revive — <Name>"; holding interact sends REVIVE_START,
 *     releasing (or leaving range) sends REVIVE_CANCEL. The server also
 *     cancels out-of-range channels itself — this is the feel layer, not
 *     the authority.
 *
 * Plus the 3D side, deliberately here rather than in the avatar system:
 * a pooled pulsing ring+beam BEACON over each downed REMOTE player
 * (visible to 80 m) and a kneel tilt on their avatar root. Both are
 * created once per downing and disposed/hidden on standing — shared
 * geometries/materials are module singletons, never per-frame allocations.
 *
 * DOM discipline matches the sibling HUDs: every text/style write is
 * cached and write-on-change; `update()` is called on the HUD throttle
 * cadence and `frameTick()` (beacon pulse + tilt) per frame writes only
 * transforms.
 */

import * as THREE from 'three';
import { gameBus } from '@engine/1-kernel/core/public-api';
import {
  isActionBindingActive,
  keyCapForAction,
} from '@engine/0-foundation/foundation/KeybindingStore';
import { isAureliaFrontierMap } from '@shared/contracts';
import type { PlayerLifeState } from '@shared/contracts';

export interface DownedLifeEntry {
  lifeState: PlayerLifeState;
  reviveProgress: number;
  downedRemainingSec: number;
  revivedByPlayerId: string | null;
}

export interface DownedHudPorts {
  getLifeEntry: (sessionId: string) => DownedLifeEntry | null;
  getLocalPlayerId: () => string | null;
  getPlayerName: (sessionId: string) => string | null;
  getPlayerPosition: (sessionId: string) => { x: number; y: number; z: number } | null;
  getLocalPosition: () => { x: number; y: number; z: number } | null;
  listDownedPlayerIds: () => string[];
  sendReviveStart: (targetId: string) => void;
  sendReviveCancel: () => void;
  sendGiveUpRespawn: () => void;
  getScene: () => THREE.Object3D | null;
  getAvatarRoot: (sessionId: string) => THREE.Object3D | null;
}

const STYLE = {
  root: [
    'position:fixed', 'left:50%', 'bottom:18%', 'transform:translateX(-50%)',
    'padding:14px 22px', 'background:rgba(44,10,10,0.88)',
    'border:1px solid #c05050', 'border-radius:0', 'color:#f3d9d0',
    'z-index:7960', 'font-family:Georgia,serif', 'text-align:center',
    'pointer-events:none', 'min-width:260px',
  ].join(';'),
  title: 'font-size:20px;letter-spacing:3px;color:#ff9d8a;',
  countdown: 'font-size:26px;font-variant-numeric:tabular-nums;color:#f7d15c;margin-top:2px;',
  reviving: 'font-size:13px;color:#b9a877;margin-top:6px;',
  giveUp: 'font-size:12px;color:#8d8570;margin-top:8px;',
  prompt: [
    'position:fixed', 'left:50%', 'bottom:22%', 'transform:translateX(-50%)',
    'padding:10px 18px', 'background:rgba(14,13,11,0.85)',
    'border:1px solid #8a6a32', 'border-radius:0', 'color:#efe4c8',
    'z-index:7960', 'font-family:Georgia,serif', 'font-size:15px',
    'text-align:center', 'pointer-events:none', 'min-width:240px',
  ].join(';'),
  barOuter: 'height:6px;background:rgba(255,255,255,0.15);margin-top:8px;',
  barFill: 'height:100%;background:#f2d06b;width:0%;',
} as const;

/** Shared beacon resources — created once, never disposed per beacon. */
const BEACON_RING_GEOMETRY = new THREE.RingGeometry(0.9, 1.18, 36);
const BEACON_BEAM_GEOMETRY = new THREE.CylinderGeometry(0.1, 0.1, 6, 8, 1, true);
const BEACON_RING_MATERIAL = new THREE.MeshBasicMaterial({
  color: 0xf2d06b, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false,
});
const BEACON_BEAM_MATERIAL = new THREE.MeshBasicMaterial({
  color: 0xf2d06b, transparent: true, opacity: 0.3, depthWrite: false,
});
const BEACON_RANGE_M = 80;
const REVIVE_PROMPT_RANGE_M = 3.0;
const GIVE_UP_HOLD_MS = 2000;
const TILT_QUATERNION = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, 0, 0));

interface BeaconEntry {
  group: THREE.Group;
  ring: THREE.Mesh;
  beam: THREE.Mesh;
  beamMaterial: THREE.MeshBasicMaterial;
  avatar: THREE.Object3D | null;
  baseQuaternion: THREE.Quaternion | null;
  baseY: number;
}

export class DownedHUD {
  private root: HTMLDivElement | null = null;
  private countdownEl: HTMLDivElement | null = null;
  private revivingEl: HTMLDivElement | null = null;
  private revivingBarEl: HTMLDivElement | null = null;
  private giveUpEl: HTMLDivElement | null = null;
  private promptEl: HTMLDivElement | null = null;
  private promptBarEl: HTMLDivElement | null = null;

  private active = false;
  private readonly disposers: Array<() => void> = [];
  private readonly beacons = new Map<string, BeaconEntry>();

  private lastCountdownText = '';
  private lastRevivingText = '';
  private lastRevivingPct = -1;
  private lastPromptText = '';
  private lastPromptPct = -1;

  private interactHeld = false;
  private giveUpHeld = false;
  private giveUpHeldSince = 0;
  private giveUpSent = false;
  private channelTargetId: string | null = null;

  constructor(private readonly ports: DownedHudPorts) {
    this.disposers.push(
      gameBus.on('gameModeStarted', ({ modeName }) => {
        this.setActive(isAureliaFrontierMap(modeName));
      }),
    );
    this.disposers.push(
      gameBus.on('gameModeEnded', ({ modeName }) => {
        if (isAureliaFrontierMap(modeName)) this.setActive(false);
      }),
    );
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.teardownDom();
      this.clearAllBeacons();
      this.removeKeyListeners();
      return;
    }
    this.buildDom();
    this.addKeyListeners();
  }

  dispose(): void {
    this.setActive(false);
    for (const dispose of this.disposers.splice(0)) dispose();
  }

  // ── DOM ────────────────────────────────────────────────────────────────

  private buildDom(): void {
    if (typeof document === 'undefined') return;
    const root = document.createElement('div');
    root.style.cssText = STYLE.root;
    root.style.display = 'none';

    const title = document.createElement('div');
    title.style.cssText = STYLE.title;
    title.textContent = 'DOWNED';
    root.appendChild(title);

    this.countdownEl = document.createElement('div');
    this.countdownEl.style.cssText = STYLE.countdown;
    root.appendChild(this.countdownEl);

    this.revivingEl = document.createElement('div');
    this.revivingEl.style.cssText = STYLE.reviving;
    root.appendChild(this.revivingEl);
    const barOuter = document.createElement('div');
    barOuter.style.cssText = STYLE.barOuter;
    this.revivingBarEl = document.createElement('div');
    this.revivingBarEl.style.cssText = STYLE.barFill;
    barOuter.appendChild(this.revivingBarEl);
    root.appendChild(barOuter);

    this.giveUpEl = document.createElement('div');
    this.giveUpEl.style.cssText = STYLE.giveUp;
    this.giveUpEl.textContent = `[${keyCapForAction('giveUp')}] Hold to Respawn Now`;
    root.appendChild(this.giveUpEl);

    document.body.appendChild(root);
    this.root = root;

    const prompt = document.createElement('div');
    prompt.style.cssText = STYLE.prompt;
    prompt.style.display = 'none';
    const promptInner = document.createElement('div');
    prompt.appendChild(promptInner);
    const promptBarOuter = document.createElement('div');
    promptBarOuter.style.cssText = STYLE.barOuter;
    this.promptBarEl = document.createElement('div');
    this.promptBarEl.style.cssText = STYLE.barFill;
    promptBarOuter.appendChild(this.promptBarEl);
    prompt.appendChild(promptBarOuter);
    document.body.appendChild(prompt);
    this.promptEl = prompt;
    this.promptTextEl = promptInner;
  }

  private promptTextEl: HTMLDivElement | null = null;

  private teardownDom(): void {
    this.root?.remove();
    this.root = null;
    this.promptEl?.remove();
    this.promptEl = null;
    this.promptTextEl = null;
    this.countdownEl = null;
    this.revivingEl = null;
    this.revivingBarEl = null;
    this.giveUpEl = null;
    this.promptBarEl = null;
    this.lastCountdownText = '';
    this.lastRevivingText = '';
    this.lastRevivingPct = -1;
    this.lastPromptText = '';
    this.lastPromptPct = -1;
    this.channelTargetId = null;
    this.giveUpSent = false;
  }

  // ── Keys ───────────────────────────────────────────────────────────────

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (isActionBindingActive(event, 'interact')) this.interactHeld = true;
    if (isActionBindingActive(event, 'giveUp')) {
      if (!this.giveUpHeld) {
        this.giveUpHeld = true;
        this.giveUpHeldSince = performance.now();
      }
      this.giveUpSent = false;
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (isActionBindingActive(event, 'interact')) {
      this.interactHeld = false;
      if (this.channelTargetId) {
        this.ports.sendReviveCancel();
        this.channelTargetId = null;
      }
    }
    if (isActionBindingActive(event, 'giveUp')) {
      this.giveUpHeld = false;
      this.giveUpSent = false;
    }
  };

  private addKeyListeners(): void {
    if (typeof window === 'undefined') return;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  private removeKeyListeners(): void {
    if (typeof window === 'undefined') return;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.interactHeld = false;
    this.giveUpHeld = false;
  }

  // ── Per-cadence DOM update (director HUD throttle) ─────────────────────

  update(): void {
    // Self-activation belt: if a DOWNED report for the local player arrives
    // without the mode-name gate having fired (solo launches announce
    // differently), turn on rather than sit invisible with dead keys.
    if (!this.active) {
      const localId = this.ports.getLocalPlayerId();
      if (localId && this.ports.getLifeEntry(localId)?.lifeState === 'DOWNED') {
        this.setActive(true);
      }
    }
    if (!this.active || !this.root) return;
    const localId = this.ports.getLocalPlayerId();
    const localEntry = localId ? this.ports.getLifeEntry(localId) : null;
    const localDowned = localEntry?.lifeState === 'DOWNED';

    // Local downed overlay.
    this.root.style.display = localDowned ? '' : 'none';
    if (localDowned && localEntry) {
      const secs = Math.max(0, Math.ceil(localEntry.downedRemainingSec));
      const text = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
      if (text !== this.lastCountdownText && this.countdownEl) {
        this.lastCountdownText = text;
        this.countdownEl.textContent = text;
      }

      const progress = localEntry.reviveProgress;
      const reviverName = localEntry.revivedByPlayerId
        ? (this.ports.getPlayerName(localEntry.revivedByPlayerId) ?? 'A teammate')
        : 'A teammate';
      const revivingText = progress > 0 ? `${reviverName} is reviving you…` : '';
      if (revivingText !== this.lastRevivingText && this.revivingEl) {
        this.lastRevivingText = revivingText;
        this.revivingEl.textContent = revivingText;
        this.revivingEl.style.display = revivingText ? '' : 'none';
      }
      const pct = Math.round(progress * 100);
      if (pct !== this.lastRevivingPct && this.revivingBarEl) {
        this.lastRevivingPct = pct;
        this.revivingBarEl.style.width = `${pct}%`;
        this.revivingBarEl.parentElement!.style.display = pct > 0 ? '' : 'none';
      }

      if (this.giveUpHeld && !this.giveUpSent
        && performance.now() - this.giveUpHeldSince >= GIVE_UP_HOLD_MS) {
        this.giveUpSent = true;
        this.ports.sendGiveUpRespawn();
      }
    }

    // Revive prompt for the nearest downed teammate.
    const localPos = this.ports.getLocalPosition();
    let promptTargetId: string | null = null;
    let promptDistance = Infinity;
    if (!localDowned && localPos) {
      for (const id of this.ports.listDownedPlayerIds()) {
        if (id === localId) continue;
        const pos = this.ports.getPlayerPosition(id);
        if (!pos) continue;
        const dist = Math.hypot(pos.x - localPos.x, pos.y - localPos.y, pos.z - localPos.z);
        if (dist <= REVIVE_PROMPT_RANGE_M && dist < promptDistance) {
          promptDistance = dist;
          promptTargetId = id;
        }
      }
    }

    if (promptTargetId && this.promptEl && this.promptTextEl) {
      this.promptEl.style.display = '';
      const name = this.ports.getPlayerName(promptTargetId) ?? 'teammate';
      const text = `[${keyCapForAction('interact')}] Hold to Revive — ${name}`;
      if (text !== this.lastPromptText) {
        this.lastPromptText = text;
        this.promptTextEl.textContent = text;
      }
      const entry = this.ports.getLifeEntry(promptTargetId);
      const pct = Math.round((entry?.reviveProgress ?? 0) * 100);
      if (pct !== this.lastPromptPct && this.promptBarEl) {
        this.lastPromptPct = pct;
        this.promptBarEl.style.width = `${pct}%`;
      }

      if (this.interactHeld && this.channelTargetId !== promptTargetId) {
        this.channelTargetId = promptTargetId;
        this.ports.sendReviveStart(promptTargetId);
      }
    } else if (this.promptEl) {
      this.promptEl.style.display = 'none';
    }

    // Channel hygiene mirrors the server's: leaving range ends ours too.
    if (this.channelTargetId && (!this.interactHeld || this.channelTargetId !== promptTargetId)) {
      this.ports.sendReviveCancel();
      this.channelTargetId = null;
    }
  }

  // ── Per-frame 3D update (beacon pulse + downed tilt) ───────────────────

  frameTick(): void {
    if (!this.active) return;
    const scene = this.ports.getScene();
    if (!scene) return;
    const localId = this.ports.getLocalPlayerId();
    const localPos = this.ports.getLocalPosition();
    const now = performance.now();
    const pulse = 1 + 0.18 * Math.sin(now * 0.006);

    const downedIds = this.ports.listDownedPlayerIds();
    const stillDowned = new Set(downedIds);

    for (const [id, entry] of [...this.beacons]) {
      if (!stillDowned.has(id)) {
        this.restoreAvatar(entry);
        entry.group.removeFromParent();
        this.beacons.delete(id);
      }
    }

    for (const id of downedIds) {
      if (id === localId) continue;
      const pos = this.ports.getPlayerPosition(id);
      if (!pos) continue;

      let entry = this.beacons.get(id);
      if (!entry) {
        const group = new THREE.Group();
        const ring = new THREE.Mesh(BEACON_RING_GEOMETRY, BEACON_RING_MATERIAL);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.1;
        const beam = new THREE.Mesh(BEACON_BEAM_GEOMETRY, BEACON_BEAM_MATERIAL);
        beam.position.y = 3.1;
        group.add(ring, beam);
        scene.add(group);

        const avatar = this.ports.getAvatarRoot(id);
        entry = {
          group,
          ring,
          beam,
          beamMaterial: BEACON_BEAM_MATERIAL,
          avatar,
          baseQuaternion: avatar ? avatar.quaternion.clone() : null,
          baseY: avatar ? avatar.position.y : pos.y,
        };
        this.beacons.set(id, entry);
      }

      entry.group.position.set(pos.x, pos.y + 0.05, pos.z);
      entry.ring.scale.setScalar(pulse);
      entry.beamMaterial.opacity = 0.22 + 0.12 * Math.sin(now * 0.006 + 1.2);
      const distToLocal = localPos
        ? Math.hypot(pos.x - localPos.x, pos.y - localPos.y, pos.z - localPos.z)
        : 0;
      entry.group.visible = distToLocal <= BEACON_RANGE_M;

      if (entry.avatar && entry.baseQuaternion) {
        entry.avatar.quaternion.copy(entry.baseQuaternion).multiply(TILT_QUATERNION);
        entry.avatar.position.y = entry.baseY - 0.32;
      }
    }
  }

  private restoreAvatar(entry: BeaconEntry): void {
    if (entry.avatar && entry.baseQuaternion) {
      entry.avatar.quaternion.copy(entry.baseQuaternion);
      entry.avatar.position.y = entry.baseY;
    }
  }

  private clearAllBeacons(): void {
    for (const entry of this.beacons.values()) {
      this.restoreAvatar(entry);
      entry.group.removeFromParent();
    }
    this.beacons.clear();
  }
}

/**
 * HitFeedback
 * Lightweight client-side visual & audio feedback for combat events.
 *
 * Features:
 *  - Hit-marker (crosshair flash) when a shot connects
 *  - Kill-confirm (different colour hit-marker) on a kill
 *  - Damage-taken indicator (screen edge flash + numeric popup)
 *  - Death overlay (full-screen red vignette + text)
 *  - Kill-confirm banner (top-centre "YOU KILLED <name>")
 *  - Screen shake (camera position offset that damps to zero)
 *  - All DOM elements are created once and reused; mount() / destroy() manage them
 */

import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { getCameraStateAdapter } from '../../2-systems/camera/CameraStateAdapter';
import { OGUI, OGUI_MOTION, OGUI_RADIUS, OGUI_SPACE, OGUI_SHADOW } from '@engine/2-systems/render/ui/OGUITheme';

export interface HitFeedbackConfig {
  /** Defaults to `OGUI.hitFlash`, not a red — the HUD's own comment says so. */
  hitMarkerColor?: string;
  /** Defaults to `OGUI.killFlash`: brighter, to separate a kill from a hit. */
  killMarkerColor?: string;
  /** ms the hit marker stays up. Default 120. */
  hitMarkerDuration?: number;
  /** World units of camera displacement at full intensity. Default 0.05. */
  screenShakeIntensity?: number;
  /** ms for the shake to decay to zero. Default 180. */
  screenShakeDuration?: number;
  enableLogging?: boolean;
}

export interface DeathScreenActions {
  onRespawnWaveOne?: () => void;
  onMainMenu?: () => void;
}

type DamageDirection = 'front' | 'back' | 'left' | 'right';

// ─── HitFeedback ─────────────────────────────────────────────────────────────

export class HitFeedback {
  private cfg: Required<HitFeedbackConfig>;

  // DOM elements
  private container: HTMLElement | null = null;
  private hitMarkerEl: HTMLElement | null = null;
  private damageFlashEl: HTMLElement | null = null;
  private deathOverlayEl: HTMLElement | null = null;
  private killBannerEl: HTMLElement | null = null;
  private damageLabelEl: HTMLElement | null = null;
  private crosshairEl: HTMLElement | null = null;
  private damageDirectionEls: Partial<Record<DamageDirection, HTMLElement>> = {};
  private damageDirectionTimeout: ReturnType<typeof setTimeout> | null = null;
  /**
   * When true the death overlay shows the auto-respawn placeholder instead of
   * the wave/main-menu buttons. Set per death by the runtime coordinator.
   */
  private deathActionsSuppressed = false;

  // Screen shake state
  private shakeIntensity = 0;
  private shakeDecay = 0;
  private shakeOffset = new THREE.Vector3();
  private shaking = false;
  private readonly shakeChannel = 'hit-feedback-shake';

  private hitMarkerTimeout: ReturnType<typeof setTimeout> | null = null;
  private killBannerTimeout: ReturnType<typeof setTimeout> | null = null;
  private deathTimeout: ReturnType<typeof setTimeout> | null = null;
  private damageLabelTimeout: ReturnType<typeof setTimeout> | null = null;
  private deathScreenActions: DeathScreenActions | null = null;
  private deathActionLocked = false;

  constructor(config: HitFeedbackConfig = {}) {
    this.cfg = {
      hitMarkerColor: config.hitMarkerColor ?? OGUI.hitFlash,
      killMarkerColor: config.killMarkerColor ?? OGUI.killFlash,
      hitMarkerDuration: config.hitMarkerDuration ?? 120,
      screenShakeIntensity: config.screenShakeIntensity ?? 0.05,
      screenShakeDuration: config.screenShakeDuration ?? 180,
      enableLogging: config.enableLogging ?? false,
    };
  }

  // ─── Lifecycle ──────────────────────────────────────────────────────────────

  mount(camera?: THREE.PerspectiveCamera): void {
    if (this.container) return;
    void camera;

    this.container = document.createElement('div');
    this.container.id = 'hit-feedback-root';
    Object.assign(this.container.style, {
      position: 'fixed',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '8000',
    });

    this._buildCrosshair();
    this._buildHitMarker();
    this._buildDamageFlash();
    this._buildDamageDirectionIndicators();
    this._buildDeathOverlay();
    this._buildKillBanner();
    this._buildDamageLabel();

    document.body.appendChild(this.container);
  }

  destroy(): void {
    getCameraStateAdapter()?.clearPositionOffset(this.shakeChannel);
    this.container?.remove();
    this.container = null;
    this.hitMarkerEl = null;
    this.damageFlashEl = null;
    this.deathOverlayEl = null;
    this.killBannerEl = null;
    this.damageLabelEl = null;
    this.crosshairEl = null;
    this.damageDirectionEls = {};
  }

  // ─── Public triggers ────────────────────────────────────────────────────────

  /** Flash hit-marker. Pass `isKill = true` for gold colour. */
  showHitMarker(isKill: boolean): void {
    if (!this.hitMarkerEl) return;

    const color = isKill ? this.cfg.killMarkerColor : this.cfg.hitMarkerColor;
    this.hitMarkerEl.style.opacity = '1';
    this.hitMarkerEl.style.color = color;

    if (this.hitMarkerTimeout) clearTimeout(this.hitMarkerTimeout);
    this.hitMarkerTimeout = setTimeout(() => {
      if (this.hitMarkerEl) this.hitMarkerEl.style.opacity = '0';
    }, this.cfg.hitMarkerDuration);
  }

  /** Show damage taken — screen-edge flash + numeric label. */
  showDamageTaken(amount: number, options?: { direction?: DamageDirection | null }): void {
    // Red edge flash
    if (this.damageFlashEl) {
      this.damageFlashEl.style.opacity = '0.55';
      requestAnimationFrame(() => {
        if (this.damageFlashEl) {
          this.damageFlashEl.style.transition = 'opacity 0.4s ease';
          this.damageFlashEl.style.opacity = '0';
        }
      });
    }

    // Numeric popup
    if (this.damageLabelEl) {
      this.damageLabelEl.textContent = `-${Math.round(amount)}`;
      this.damageLabelEl.style.opacity = '1';
      this.damageLabelEl.style.transform = 'translate(-50%, 0)';

      if (this.damageLabelTimeout) clearTimeout(this.damageLabelTimeout);
      this.damageLabelTimeout = setTimeout(() => {
        if (this.damageLabelEl) {
          this.damageLabelEl.style.opacity = '0';
          this.damageLabelEl.style.transform = 'translate(-50%, -24px)';
        }
      }, 800);
    }

    this._showDamageDirection(options?.direction ?? null);

    // Camera shake on damage
    this._triggerShake(this.cfg.screenShakeIntensity * 1.5);
  }

  /** Flash kill-confirm hit-marker (gold) and show banner. */
  showKillConfirm(targetId: string): void {
    this.showHitMarker(true);
    this._showKillBanner(`ENEMY ELIMINATED`);
  }

  /** Show full-screen death overlay. */
  showDeathScreen(killedById: string): void {
    if (!this.deathOverlayEl) return;
    const hasActions = !this.deathActionsSuppressed
      && Boolean(this.deathScreenActions?.onRespawnWaveOne || this.deathScreenActions?.onMainMenu);
    this.deathActionLocked = false;

    // Rebuilt with DOM nodes, not markup.
    //
    // `killedById` is a network-supplied id, and it was interpolated straight
    // into an `innerHTML` string — on the one screen the player is guaranteed
    // to be looking at, and the one where a name containing markup is most
    // likely to appear. Assigned as text instead.
    this.deathOverlayEl.textContent = '';

    const headline = document.createElement('div');
    Object.assign(headline.style, {
      fontSize: '32px',
      letterSpacing: '6px',
      color: OGUI.deathText,
      textTransform: 'uppercase',
    });
    headline.textContent = 'You died';

    const byLine = document.createElement('div');
    Object.assign(byLine.style, {
      fontSize: '12px',
      marginTop: '10px',
      color: OGUI.hpLow,
    });
    byLine.textContent = killedById ? `by ${killedById}` : '';

    this.deathOverlayEl.appendChild(headline);
    this.deathOverlayEl.appendChild(byLine);

    if (hasActions) {
      const actions = document.createElement('div');
      Object.assign(actions.style, {
        display: 'flex',
        gap: '12px',
        marginTop: '22px',
        pointerEvents: 'auto',
      });

      const makeAction = (text: string, background: string, handler: (() => void) | undefined): HTMLButtonElement => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        Object.assign(button.style, {
          padding: '10px 14px',
          border: `1px solid ${OGUI.borderSel}`,
          background,
          color: OGUI.textPri,
          fontFamily: OGUI.font,
          fontSize: '11px',
          letterSpacing: '0.8px',
          textTransform: 'uppercase',
          cursor: 'pointer',
        });
        if (handler) {
          button.addEventListener('click', () => {
            if (this.deathActionLocked) return;
            this.deathActionLocked = true;
            handler();
          });
        }
        return button;
      };

      actions.appendChild(makeAction('Respawn wave 1', OGUI.bgSelected, () => {
        this.deathScreenActions?.onRespawnWaveOne?.();
      }));
      actions.appendChild(makeAction('Main menu', 'rgba(0,0,0,0.35)', () => {
        this.deathScreenActions?.onMainMenu?.();
      }));
      this.deathOverlayEl.appendChild(actions);
    } else {
      const pending = document.createElement('div');
      Object.assign(pending.style, {
        fontSize: '10px',
        marginTop: '18px',
        color: OGUI.textDim,
        letterSpacing: '2px',
        textTransform: 'uppercase',
      });
      pending.textContent = 'Respawning…';
      this.deathOverlayEl.appendChild(pending);
    }

    this.deathOverlayEl.style.opacity = '1';
    this.deathOverlayEl.style.pointerEvents = hasActions ? 'auto' : 'none';

    this._triggerShake(this.cfg.screenShakeIntensity * 3);

    if (this.deathTimeout) clearTimeout(this.deathTimeout);
    if (!hasActions) {
      this.deathTimeout = setTimeout(() => {
        if (this.deathOverlayEl) {
          this.deathOverlayEl.style.transition = `opacity ${OGUI_MOTION.slow} ${OGUI_MOTION.ease}`;
          this.deathOverlayEl.style.opacity = '0';
        }
      }, 2500);
    }
  }

  /** Hide death overlay (e.g. on respawn). */
  hideDeathScreen(): void {
    if (!this.deathOverlayEl) return;
    this.deathOverlayEl.style.opacity = '0';
    this.deathOverlayEl.style.pointerEvents = 'none';
    this.deathActionLocked = false;
    if (this.deathTimeout) {
      clearTimeout(this.deathTimeout);
      this.deathTimeout = null;
    }
  }

  setDeathActions(actions: DeathScreenActions | null): void {
    this.deathScreenActions = actions;
  }

  /**
   * Suppresses the death-screen action buttons, forcing the auto-respawn path.
   *
   * "RESPAWN WAVE 1" is horde-mode vocabulary. Persistent open-world modes have
   * no waves, so offering it there (as happened in Aurelia Frontier) offered a
   * control that did not describe the mode the player was actually in.
   */
  setDeathActionsSuppressed(suppressed: boolean): void {
    this.deathActionsSuppressed = suppressed;
  }

  /**
   * Show / hide the persistent crosshair.
   *
   * DEPRECATED as a crosshair control, and it no longer touches the HUD.
   *
   * This used to reach for `document.getElementById('_hud_crosshair')` and write
   * `display` on it, on the strength of a comment claiming the HUD "is the only
   * thing that writes its `display`" — which this method contradicted three lines
   * later. Two writers on one element is what forced `HUDSystem._applyMode` into
   * reading the element back to guess who hid it, and that read-back latched the
   * reticle off for the rest of the session.
   *
   * The observable damage was worse than a fight between two writers. This layer
   * is constructed LAZILY on the first connected shot, and its coordinator seeds
   * the visibility flag with `false` — so the first hit marker arrived by writing
   * `display: 'none'` onto the HUD's crosshair. Shoot something, lose your aim
   * point, with no error anywhere.
   *
   * Callers that genuinely need the reticle hidden now go through
   * `HUDSystem.setCrosshairVisible`, which owns the decision and survives a mode
   * switch. The method is kept because it is still on the public bridge, and it
   * still hides this layer's own placeholder node so nothing can occupy the
   * centre of the screen; it just no longer reaches outside its own DOM.
   */
  setCrosshairVisible(_visible: boolean): void {
    // The local node holds no visual content; hide it unconditionally so nothing
    // occupies the centre of the screen.
    if (this.crosshairEl) this.crosshairEl.style.display = 'none';
  }

  // ─── Per-frame update (screen shake) ────────────────────────────────────────

  update(deltaTime: number): void {
    const cameraAdapter = getCameraStateAdapter();
    if (!this.shaking || !cameraAdapter) return;

    this.shakeIntensity -= this.shakeDecay * deltaTime;

    if (this.shakeIntensity <= 0) {
      this.shakeIntensity = 0;
      this.shaking = false;
      this.shakeOffset.set(0, 0, 0);
      cameraAdapter.clearPositionOffset(this.shakeChannel);
      return;
    }

    this.shakeOffset.set(
      (Engine.random.next() - 0.5) * 2 * this.shakeIntensity,
      (Engine.random.next() - 0.5) * 2 * this.shakeIntensity,
      0,
    );
    cameraAdapter.setPositionOffset(this.shakeChannel, this.shakeOffset);
  }

  // ─── Private methods ────────────────────────────────────────────────────────

  private _triggerShake(intensity: number): void {
    const cameraAdapter = getCameraStateAdapter();
    if (!cameraAdapter) return;
    if (this.shaking) {
      cameraAdapter.clearPositionOffset(this.shakeChannel);
      this.shakeOffset.set(0, 0, 0);
    }
    this.shakeIntensity = intensity;
    this.shakeDecay = intensity / (this.cfg.screenShakeDuration / 1000);
    this.shaking = true;
  }

  private _showKillBanner(text: string): void {
    if (!this.killBannerEl) return;
    this.killBannerEl.textContent = text;
    this.killBannerEl.style.opacity = '1';
    this.killBannerEl.style.transform = 'translateX(-50%) translateY(0)';

    if (this.killBannerTimeout) clearTimeout(this.killBannerTimeout);
    this.killBannerTimeout = setTimeout(() => {
      if (this.killBannerEl) {
        this.killBannerEl.style.opacity = '0';
        this.killBannerEl.style.transform = 'translateX(-50%) translateY(-12px)';
      }
    }, 1400);
  }

  // ─── DOM builders ────────────────────────────────────────────────────────────

  private _buildCrosshair(): void {
    // There is exactly ONE crosshair, and it belongs to HUDSystem.
    //
    // This used to build a second one — a `+` glyph in `monospace` at 20px,
    // absolutely centred on the same container. Both were mounted, so the
    // player aimed through two reticles stacked on the same pixel, rendered in
    // two different fonts at two different sizes, and the HUD's four-tick
    // version underneath a plus sign. It is also a plain text character, which
    // means its weight, size and baseline came from the font rather than from
    // the interface.
    //
    // The element is kept because `setCrosshairVisible` is a public API other
    // systems call, and because this layer's damage indicators are positioned
    // relative to the same centre. What is removed is the second reticle.
    this.crosshairEl = document.createElement('div');
    Object.assign(this.crosshairEl.style, {
      position: 'absolute',
      top: '50%',
      left: '50%',
      width: '1px',
      height: '1px',
      transform: 'translate(-50%, -50%)',
      pointerEvents: 'none',
      userSelect: 'none',
      // No visual content. The HUD owns the reticle; this node survives only so
      // the visibility toggle keeps working for callers that already use it.
      opacity: '0',
    });
    this.container!.appendChild(this.crosshairEl);
  }

  private _buildHitMarker(): void {
    // Four diagonal ticks, not the "✕" glyph.
    //
    // An `✕` is a font-dependent character: its weight and size came from
    // whatever monospace the platform substituted, it sat on a text baseline
    // rather than on the centre of the box, and it is the single element the
    // player is looking straight at when they need to know whether a shot
    // connected. Four ticks are the same mark, drawn by the interface, and
    // they read clearly at any resolution.
    this.hitMarkerEl = document.createElement('div');
    Object.assign(this.hitMarkerEl.style, {
      position: 'absolute',
      top: '50%',
      left: '50%',
      width: '26px',
      height: '26px',
      transform: 'translate(-50%, -50%)',
      color: this.cfg.hitMarkerColor,
      opacity: '0',
      transition: `opacity ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}`,
      pointerEvents: 'none',
      userSelect: 'none',
    });

    // Upper-left to lower-right, and the mirror of it.
    for (const [offsetX, offsetY, rotate] of [
      ['-8px', '-8px', '45deg'],
      ['8px', '8px', '45deg'],
      ['8px', '-8px', '-45deg'],
      ['-8px', '8px', '-45deg'],
    ] as const) {
      const tick = document.createElement('div');
      Object.assign(tick.style, {
        position: 'absolute',
        left: offsetX,
        top: offsetY,
        width: '7px',
        height: '2px',
        background: 'currentColor',
        boxShadow: '0 0 6px currentColor',
        transform: `translate(-50%, -50%) rotate(${rotate})`,
        borderRadius: OGUI_RADIUS.sm,
      });
      this.hitMarkerEl.appendChild(tick);
    }

    this.container!.appendChild(this.hitMarkerEl);
  }

  private _buildDamageFlash(): void {
    this.damageFlashEl = document.createElement('div');
    Object.assign(this.damageFlashEl.style, {
      position: 'absolute',
      inset: '0',
      background:
        `radial-gradient(ellipse at center, transparent 40%, ${OGUI.dmgFlash} 100%)`,
      opacity: '0',
      pointerEvents: 'none',
    });
    this.container!.appendChild(this.damageFlashEl);
  }

  private _buildDamageDirectionIndicators(): void {
    // The four direction markers. They were `OGUI.hitFlash` — the same neutral
    // grey as the crosshair — with a white glow, so the marker that is supposed
    // to say "damage came from THAT side" was the same colour as the thing you
    // are aiming past. They now carry the damage red, which is the one colour
    // the interface reserves for "this is hurting you".
    const makeIndicator = (direction: DamageDirection, style: Partial<CSSStyleDeclaration>): void => {
      const el = document.createElement('div');
      Object.assign(el.style, {
        position: 'absolute',
        left: '50%',
        top: '50%',
        background: OGUI.dmgFlash,
        border: `1px solid ${OGUI.hpLow}`,
        opacity: '0',
        pointerEvents: 'none',
        transition: `opacity ${OGUI_MOTION.base} ${OGUI_MOTION.ease}`,
        ...style,
      });
      this.container!.appendChild(el);
      this.damageDirectionEls[direction] = el;
    };

    makeIndicator('front', {
      width: '80px',
      height: '5px',
      marginLeft: '-40px',
      marginTop: '-72px',
      borderRadius: '4px',
    });
    makeIndicator('back', {
      width: '80px',
      height: '5px',
      marginLeft: '-40px',
      marginTop: '66px',
      borderRadius: '4px',
    });
    makeIndicator('left', {
      width: '5px',
      height: '80px',
      marginLeft: '-72px',
      marginTop: '-40px',
      borderRadius: '4px',
    });
    makeIndicator('right', {
      width: '5px',
      height: '80px',
      marginLeft: '66px',
      marginTop: '-40px',
      borderRadius: '4px',
    });
  }

  private _buildDeathOverlay(): void {
    this.deathOverlayEl = document.createElement('div');
    Object.assign(this.deathOverlayEl.style, {
      position: 'absolute',
      inset: '0',
      background: OGUI.deathBg,
      opacity: '0',
      transition: 'opacity 0.3s',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      // Was `"Courier New", monospace` — a different font from the rest of the
      // interface, on the one screen the player is guaranteed to read.
      fontFamily: OGUI.font,
      pointerEvents: 'none',
    });
    this.container!.appendChild(this.deathOverlayEl);
  }

  private _buildKillBanner(): void {
    this.killBannerEl = document.createElement('div');
    Object.assign(this.killBannerEl.style, {
      position: 'absolute',
      // Sits at 20% — the same band the HUD uses for the spectator banner
      // (anchored at 13%). A kill while spectating is not a real combination,
      // but the notification panel occupies that band too and the two would
      // overlap. 26% clears the HUD's notification and stays in the upper
      // third, where a kill confirmation belongs.
      top: '26%',
      left: '50%',
      transform: 'translateX(-50%) translateY(0)',
      color: OGUI.killFlash,
      fontFamily: OGUI.font,
      fontSize: '13px',
      letterSpacing: '3px',
      textTransform: 'uppercase',
      // Carries the same panel treatment as every other HUD message. It was
      // bare text on the scene, so a gold kill banner over a bright desert
      // was the one confirmation the player could miss.
      padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.md}`,
      background: OGUI.bgBase,
      border: `1px solid ${OGUI.border}`,
      borderRadius: OGUI_RADIUS.none,
      boxShadow: OGUI_SHADOW.panel,
      opacity: '0',
      transition: `opacity ${OGUI_MOTION.base} ${OGUI_MOTION.ease}, transform ${OGUI_MOTION.base} ${OGUI_MOTION.ease}`,
      pointerEvents: 'none',
      whiteSpace: 'nowrap',
    });
    this.container!.appendChild(this.killBannerEl);
  }

  private _buildDamageLabel(): void {
    this.damageLabelEl = document.createElement('div');
    Object.assign(this.damageLabelEl.style, {
      position: 'absolute',
      top: '45%',
      left: '50%',
      transform: 'translate(-50%, 0)',
      color: OGUI.hpLow,
      fontFamily: OGUI.font,
      fontSize: '16px',
      fontWeight: 'bold',
      // Two hits in the same frame produce "-8" and "-112" side by side. Without
      // tabular figures the popup re-centres on every different digit count, so
      // the number appears to move as it is being read.
      fontVariantNumeric: 'tabular-nums',
      textShadow: '0 1px 4px rgba(0,0,0,0.95)',
      opacity: '0',
      transition: `opacity ${OGUI_MOTION.slow} ${OGUI_MOTION.ease}, transform ${OGUI_MOTION.slow} ${OGUI_MOTION.ease}`,
      pointerEvents: 'none',
    });
    this.container!.appendChild(this.damageLabelEl);
  }

  private _showDamageDirection(direction: DamageDirection | null): void {
    const indicators = this.damageDirectionEls;
    (['front', 'back', 'left', 'right'] as DamageDirection[]).forEach((entry) => {
      const el = indicators[entry];
      if (el) {
        el.style.opacity = entry === direction ? '0.95' : '0';
      }
    });

    if (this.damageDirectionTimeout) {
      clearTimeout(this.damageDirectionTimeout);
    }

    this.damageDirectionTimeout = setTimeout(() => {
      (['front', 'back', 'left', 'right'] as DamageDirection[]).forEach((entry) => {
        const el = indicators[entry];
        if (el) {
          el.style.opacity = '0';
        }
      });
    }, 360);
  }
}

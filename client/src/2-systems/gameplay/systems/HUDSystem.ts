/**
 * HUDSystem
 * DOM-based minimal HUD for health, ammo, debug info, and player list.
 * Integrates with HealthSystem, WeaponSystem, and StateManager subscriptions.
 *
 * Now supports mode-aware rendering:
 *   'play'      — health bar, ammo, crosshair, round timer, kill count
 *   'editor'    — editor mode badge, entity count, no crosshair/health
 *   'spectator' — spectating banner, free-cam hint, no health/ammo
 *   'hidden'    — nothing rendered
 *
 * Usage:
 *   import { HUDSystem } from './systems/HUDSystem';
 *
 *   const hud = new HUDSystem({ health, weapons });
 *   hud.mount();
 *   hud.setPlayerId('player_01');
 *   hud.setPlayerMode('play');
 *   onUpdate((dt) => hud.update(dt));
 *   hud.show();
 */

import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { OGUI, OGUI_SPACE, OGUI_MOTION, OGUI_RADIUS } from '@engine/2-systems/render/ui/OGUITheme';
import type { TropicalHorrorArchetypeDefinition } from '@engine/2-systems/ArchetypeDefinitions';
import { levelForXp, xpThresholdForLevel, PROGRESSION_MAX_LEVEL } from '@shared/contracts';
import type { EntityAttributeStore } from './gas/AttributeContainer';
import type { ToolbarSlot, ToolbarSystem } from './inventory/ToolbarSystem';
import { tomeTagForItem } from '@shared/contracts';
import { DEFAULT_THEME, HUD_GUTTER, HUD_GUTTER_STACK, HUD_REFERENCE_MIN_DIM, HUD_SCALE_MAX, HUD_SCALE_MIN, HUD_SCALABLE_PROPS, PANEL_BOX_SHADOW, XP_BAR_FILL, LOW_AMMO_THRESHOLD, CRITICAL_HP_FRACTION } from './HUDSystemConstants';
import type { HUDTheme, HealthSystemAdapter, PanelAnchor, PlayerHUDMode, StateManagerAdapter, WeaponDefinitionAdapter, WeaponSystemAdapter, HUDConfig, HUDRuntimeControlDefinition, HUDRuntimePanelDefinition } from './HUDSystemTypes';
import { t, onLocaleChange } from '@engine/0-foundation/foundation/i18n';
import { DEFAULT_CROSSHAIR_SPREAD } from './feel/CrosshairSpread';

/**
 * XP bar accent. Health is green, shield is blue, ammo is amber — XP is its own
 * meter and needs its own colour, or it reads as a second health bar (HUD-003).
 */

/** Uppercase micro-label used above a value. */
function labelStyle(color: string): Partial<CSSStyleDeclaration> {
  return {
    color,
    fontSize: '9px',
    letterSpacing: '2px',
    lineHeight: '1',
    textTransform: 'uppercase',
  };
}

/**
 * Multiply every px token in a style value by `scale`.
 *
 * Identity at scale 1 — the early return is the reason every existing HUD
 * pixel assertion still passes untouched.
 */
export function scaleCssText(value: string | number, scale: number): string | number {
  if (scale === 1) return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.round(value * scale) : value;
  }
  return value.replace(/(-?\d*\.?\d+)px/g, (_match, px: string) => `${Math.round(Number.parseFloat(px) * scale)}px`);
}

/**
 * True when a style property carries geometry that scales with the HUD.
 */
export function isHudScalableStyleProp(prop: string): boolean {
  return HUD_SCALABLE_PROPS.has(prop);
}

/** Positions a panel against one edge without repeating the same string 6×. */
/**
 * Whether the document is right-to-left.
 *
 * The HUD's panels are pinned to corners, and a right-to-left language reads
 * from the other side: the health panel belongs on the right when the text
 * starts on the right. `dir` on `<html>` is the single source of truth for
 * that — the same attribute the browser itself uses — so the HUD asks the
 * document rather than keeping a second copy of the direction that could
 * disagree with it.
 */
function isRtlDocument(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement?.getAttribute('dir') === 'rtl';
}

/**
 * The two inline sides, swapped under RTL.
 *
 * `start` is the side the text begins on, `end` the side it finishes on.
 * Mirroring the HUD means using `start` where the layout used "left".
 */
function inlineSides(): { start: 'left' | 'right'; end: 'left' | 'right' } {
  return isRtlDocument() ? { start: 'right', end: 'left' } : { start: 'left', end: 'right' };
}

function anchorPanel(el: HTMLElement, anchor: PanelAnchor, scale: number = 1): void {
  const style = el.style;
  const gutter = scaleCssText(HUD_GUTTER, scale) as string;
  const sides = inlineSides();
  switch (anchor) {
    case 'topLeft':
      Object.assign(style, { top: gutter, [sides.start]: gutter, [sides.end]: '' });
      return;
    case 'topCenter':
      Object.assign(style, { top: gutter, left: '50%', transform: 'translateX(-50%)' });
      return;
    case 'topRight':
      Object.assign(style, { top: gutter, [sides.end]: gutter, [sides.start]: '' });
      return;
    case 'bottomLeft':
      Object.assign(style, { bottom: gutter, [sides.start]: gutter, [sides.end]: '' });
      return;
    case 'bottomRight':
      Object.assign(style, { bottom: gutter, [sides.end]: gutter, [sides.start]: '' });
      return;
    case 'centerTop':
      Object.assign(style, { top: '13%', left: '50%', transform: 'translateX(-50%)' });
      return;
  }
}

/**
 * The HUD scale for a viewport, from its SHORTEST dimension.
 *
 * The shortest dimension is the one that matters: landscape on a phone is
 * 390px tall, and that height is what the health/ammo panels and the touch
 * sticks are actually fighting over. A non-finite or zero viewport (a DOM shim,
 * a headless harness with no layout) returns 1 rather than collapsing the HUD.
 */
export function computeHudScale(viewportWidth: number, viewportHeight: number): number {
  const minDim = Math.min(viewportWidth, viewportHeight);
  if (!Number.isFinite(minDim) || minDim <= 0) return 1;
  const raw = minDim / HUD_REFERENCE_MIN_DIM;
  return Math.min(HUD_SCALE_MAX, Math.max(HUD_SCALE_MIN, raw));
}

export class HUDSystem {
  private health:       HealthSystemAdapter | null;
  private weapons:      WeaponSystemAdapter | null;
  private attributes:   EntityAttributeStore | null = null;
  private toolbar:      ToolbarSystem | null = null;
  private satchel:      { getFillFraction: () => number; getItemCount: () => number; getCapacity: () => number } | null = null;
  private stateManager: StateManagerAdapter | null;
  private theme:        HUDTheme;
  private playerId:     string        = 'player';
  private showDebug:    boolean;
  private systemContext: SystemContext | null = null;
  private archetypeName = '';
  private archetypeTitle = '';

  // Mode state
  private playerMode:         PlayerHUDMode = 'play';
  private roundNumber:        number = 0;
  private kills:              number = 0;
  private deaths:             number = 0;
  private roundTimeRemaining: number = 0;  // seconds
  private killLimit:          number = 0;
  private waveStatusText:     string = '';
  private enemiesRemaining:   number | null = null;
  private isHordeModeActive:  boolean = false;
  private spectatingName:     string = '';
  private entityCount:        number = 0;
  private team:               'none' | 'red' | 'blue' = 'none';
  private playerName:         string = '';

  // Mana bar (shown only when a skill tome is the active toolbar slot)
  private manaEl:           HTMLDivElement | null = null;
  private manaLabelEl:      HTMLDivElement | null = null;
  private activeTomeTag:    string | null = null;
  /**
   * Tome locked-reason provider (itemId → reason | null), injected by the
   * composition root. Null = tome gating is not wired into the held-item
   * label. Subscribed to eligibility changes so the label refreshes while
   * the slot stays put (level-up, respec, tome gained/lost).
   */
  private tomeLockProvider: ((itemId: string) => string | null) | null = null;
  private tomeEligibilityUnsubscribe: (() => void) | null = null;

  // DOM
  private root:             HTMLDivElement | null = null;
  private atmosphereEl:     HTMLDivElement | null = null;
  private healthBar:        HTMLDivElement | null = null;
  private rpgDockEl:         HTMLDivElement | null = null;
  private healthOrbLiquidEl: HTMLDivElement | null = null;
  private manaOrbLiquidEl:   HTMLDivElement | null = null;
  private healthFill:       HTMLDivElement | null = null;
  private shieldBar:        HTMLDivElement | null = null;
  private shieldFill:       HTMLDivElement | null = null;
  private xpBar:            HTMLDivElement | null = null;
  private xpFill:           HTMLDivElement | null = null;
  private xpText:           HTMLDivElement | null = null;
  private healthText:       HTMLDivElement | null = null;
  private healthAreaEl:     HTMLDivElement | null = null;
  private ammoEl:           HTMLDivElement | null = null;
  private ammoReserveEl:    HTMLDivElement | null = null;
  private ammoAreaEl:       HTMLDivElement | null = null;
  private weaponNameEl:     HTMLDivElement | null = null;
  private reloadingEl:      HTMLDivElement | null = null;
  private satchelLabelEl:   HTMLDivElement | null = null;
  private satchelBarEl:     HTMLDivElement | null = null;
  private satchelFillEl:    HTMLDivElement | null = null;
  private satchelTextEl:    HTMLDivElement | null = null;
  /** Last `count/capacity` written to the satchel HUD (write-on-change). */
  private satchelHudKey = '';
  private satchelHudShown: boolean | null = null;
  private debugEl:          HTMLDivElement | null = null;
  private crosshairEl:      HTMLDivElement | null = null;
  /** The four ticks, in creation order: top, bottom, left, right. */
  private crosshairTicks:   HTMLDivElement[] = [];
  /**
   * Current reticle gap in px. Pushed by the runtime, which owns the spread
   * state (the same state the weapon fires from); the HUD only draws it.
   */
  private crosshairGapPx:   number = DEFAULT_CROSSHAIR_SPREAD.baseGap;
  private damageFlashEl:    HTMLDivElement | null = null;
  private playerListEl:     HTMLDivElement | null = null;
  private notificationEl:   HTMLDivElement | null = null;
  private archetypeBadgeEl: HTMLDivElement | null = null;
  private editorEntityCountEl: HTMLDivElement | null = null;
  /** The "Health" caption above the bar — text, so it follows the language. */
  private healthLabelEl:    HTMLDivElement | null = null;
  /** The "Editor Mode" heading inside the editor badge. */
  private editorBadgeHeadingEl: HTMLDivElement | null = null;

  // Mode-specific layers
  private playLayerEl:       HTMLDivElement | null = null;  // round timer + kills (top-centre)
  private editorBadgeEl:     HTMLDivElement | null = null;  // editor mode badge (top-left)
  private spectatorBannerEl: HTMLDivElement | null = null;  // spectating banner (centre-top)
  private teamBarEl:         HTMLDivElement | null = null;  // team colour bar (bottom health area)
  private timerEl:           HTMLDivElement | null = null;
  private roundInfoEl:       HTMLDivElement | null = null;
  private enemyInfoEl:       HTMLDivElement | null = null;
  private runtimePanelHostEl: HTMLDivElement | null = null;

  private readonly runtimePanelDefinitions = new Map<string, HUDRuntimePanelDefinition>();
  private readonly runtimePanelElements = new Map<string, HTMLDivElement>();

  /**
   * How the HUD's panels are pinned to the corners.
   *
   * Re-applied when the language changes, because a right-to-left language
   * MIRRORS the corners: the panels are positioned from the document's
   * direction, and the direction is part of the language. Without this the
   * Arabic HUD would keep the health panel on the left while its text ran
   * from the right — a layout that reads as a mistake even though every
   * string is correct.
   */
  private readonly anchorAppliers: Array<() => void> = [];

  private visible:           boolean = false;
  private mounted:           boolean = false;

  /**
   * Current HUD scale, from `computeHudScale`. Baked into every px value at
   * element-creation time (see the auto-scale block near `HUD_GUTTER`), so a
   * scale change is a DOM REBUILD, not a re-style.
   */
  private hudScale:          number = 1;
  /** Debounce handle for the viewport-resize rebuild. */
  private scaleRebuildTimer: ReturnType<typeof setTimeout> | null = null;
  /** Scale changes smaller than this do not justify a rebuild. */
  private readonly scaleRebuildEpsilon = 0.02;

  // State
  private fps:               number = 0;
  private fpsTimer:          number = 0;
  private frameCount:        number = 0;
  private damageFlashTimer:  number = 0;
  private notificationTimer: number = 0;
  private hudSyncAccumulator: number = 0;
  private debugSyncAccumulator: number = 0;
  /**
   * Whether the health bar is currently below the critical threshold.
   *
   * Cached because the critical treatment is applied by toggling a class, and
   * `_updateHealth` runs ten times a second. Writing the class every time would
   * re-trigger the animation on every tick instead of letting it loop.
   */
  private healthIsCritical:  boolean = false;
  /**
   * Whether something outside the player-mode machinery has turned the crosshair
   * off — a menu, a cutscene, a scripted beat. This is NOT the crosshair's
   * visibility; it is one of the two inputs `_applyMode` combines. Kept as its
   * own field so `_applyMode` never has to infer it by reading back the element
   * it is about to write, which latched the reticle off permanently.
   */
  private crosshairSuppressedExternally = false;

  // Unsubscribe handles
  private unsubs: Array<() => void> = [];
  /**
   * The language-change subscription.
   *
   * Held on the instance and released in `unmount()`: a HUD that is mounted
   * and unmounted a hundred times (the editor's play cycle) would otherwise
   * leave a hundred listeners on the localisation module, each one holding a
   * DOM tree that is no longer in the document.
   */
  private localeUnsubscribe: (() => void) | null = null;

  constructor(config: HUDConfig = {}) {
    this.health       = config.health       ?? null;
    this.weapons      = config.weapons      ?? null;
    this.attributes   = config.attributes   ?? null;
    this.stateManager = config.stateManager ?? null;
    this.showDebug    = config.showDebug    ?? false;
    this.playerMode   = config.playerMode   ?? (this.stateManager ? 'hidden' : 'play');
    this.theme        = { ...DEFAULT_THEME, ...(config.theme ?? {}) };
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.health = (ctx.systems.healthSystem as HealthSystemAdapter | undefined) ?? this.health;
    this.weapons = (ctx.systems.weaponSystem as WeaponSystemAdapter | undefined) ?? this.weapons;
    this.attributes = (ctx.systems.gasAttributes as EntityAttributeStore | undefined) ?? this.attributes;
  }

  /** Inject the entity attribute store for Mana reads. */
  setAttributes(store: EntityAttributeStore): void {
    this.attributes = store;
  }

  /** Inject the toolbar so the HUD knows when a skill tome is the active slot. */
  setToolbar(toolbar: ToolbarSystem): void {
    this.toolbar = toolbar;
    toolbar.onActiveSlotChange((slot) => this._onActiveSlotChanged(slot));
    this._onActiveSlotChanged(toolbar.getActiveSlot());
    this._updateHeldItemLabel();
  }

  /** Inject the satchel so the HUD can show backpack fill level. */
  setSatchel(satchel: { getFillFraction: () => number; getItemCount: () => number; getCapacity: () => number }): void {
    this.satchel = satchel;
  }

  /**
   * Inject the tome lock provider so the held-item label can show WHY an
   * active tome cannot be cast (e.g. "Requires 16 energy"). Same thunk
   * discipline as the satchel provider: the HUD never imports the bridge —
   * the composition root hands it a closure. Null unwires the label suffix.
   */
  setTomeLockProvider(provider: ((itemId: string) => string | null) | null): void {
    this.tomeLockProvider = provider;
    this._subscribeTomeEligibility();
    this._updateHeldItemLabel();
  }

  private _subscribeTomeEligibility(): void {
    this.tomeEligibilityUnsubscribe?.();
    this.tomeEligibilityUnsubscribe = null;
    if (!this.tomeLockProvider) return;
    this.tomeEligibilityUnsubscribe = gameBus.on('SPELL_TOME_ELIGIBILITY_CHANGED', () => {
      this._updateHeldItemLabel();
    });
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: this.tomeLockProvider !== null,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'ok',
      active: this.visible,
      metrics: {
        hasSystemContext: this.systemContext !== null,
        mounted: this.mounted,
        visible: this.visible,
        playerMode: this.playerMode,
        playerId: this.playerId,
        hudScale: this.hudScale,
      },
    };
  }

  /** The scale the HUD geometry is currently baked at (1 = design size). */
  getHudScale(): number {
    return this.hudScale;
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  mount(): void {
    if (this.mounted) return;
    this.hudScale = computeHudScale(
      typeof window !== 'undefined' ? window.innerWidth : 0,
      typeof window !== 'undefined' ? window.innerHeight : 0,
    );
    this._buildDOM();
    this._attachStateSubscriptions();
    this.mounted = true;
    // The HUD is built in the active language, and a language change has to
    // RE-BUILD the text — a caption that said "Health" in every language was
    // never localised at all. The subscription is what makes the switch real
    // rather than a table nobody reads.
    this.localeUnsubscribe = onLocaleChange(() => this._applyLocaleStrings());
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.onViewportResize);
      this.unsubs.push(() => {
        window.removeEventListener('resize', this.onViewportResize);
        if (this.scaleRebuildTimer !== null) {
          clearTimeout(this.scaleRebuildTimer);
          this.scaleRebuildTimer = null;
        }
      });
    }
    // Tome eligibility refresh is mount-scoped: unmount released it, and a
    // remount (editor play cycle) resumes it when a provider is still wired.
    this._subscribeTomeEligibility();
  }

  unmount(): void {
    if (!this.mounted || !this.root) return;
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    // Released here, not in `_resetStateSubscriptions`: the language
    // subscription belongs to the MOUNT, not to the state channels, and a
    // subscription that outlives the DOM keeps a detached tree alive.
    if (this.localeUnsubscribe) {
      this.localeUnsubscribe();
      this.localeUnsubscribe = null;
    }
    // Released with the mount, like the locale subscription above: a detached
    // HUD refreshing its label would keep the bridge's emissions alive.
    if (this.tomeEligibilityUnsubscribe) {
      this.tomeEligibilityUnsubscribe();
      this.tomeEligibilityUnsubscribe = null;
    }
    document.body.removeChild(this.root);
    this.root = null;
    this.runtimePanelHostEl = null;
    this.runtimePanelElements.clear();
    this.mounted = false;
  }

  /**
   * Viewport resize → HUD scale. Debounced, because a drag-resize fires this
   * per pixel and each scale step is a full DOM rebuild; a rotation or a
   * windowed/phone switch fires it once and must land on the next frame.
   *
   * The epsilon matters as much as the debounce: without it, a 1px nudge that
   * moves the scale by 0.001 rebuilds the HUD for no visible change, and the
   * rebuild drops the damage-flash opacity and the notification text.
   */
  private onViewportResize = (): void => {
    if (!this.mounted) return;
    if (this.scaleRebuildTimer !== null) clearTimeout(this.scaleRebuildTimer);
    this.scaleRebuildTimer = setTimeout(() => {
      this.scaleRebuildTimer = null;
      if (!this.mounted) return;
      const next = computeHudScale(window.innerWidth, window.innerHeight);
      if (Math.abs(next - this.hudScale) < this.scaleRebuildEpsilon) return;
      this.hudScale = next;
      this.rebuildScaledDom();
    }, 120);
  };

  /**
   * Rebuild the HUD DOM at the current scale.
   *
   * `_buildDOM` reassigns every element reference and ends with `_applyMode`,
   * so mode, visibility, the external crosshair suppression and the runtime
   * panels all come back from the fields that already own them — the rebuild
   * deliberately holds no state of its own. Subscriptions are NOT re-attached:
   * they live in `this.unsubs` and outlive the DOM.
   */
  private rebuildScaledDom(): void {
    if (!this.mounted) return;
    const previousRoot = this.root;
    if (previousRoot?.parentElement) {
      previousRoot.parentElement.removeChild(previousRoot);
    }
    this.root = null;
    this._buildDOM();
  }

  show(): void {
    this._applyVisibilityState(true);
  }

  hide(): void {
    this._applyVisibilityState(false);
  }

  isVisible(): boolean {
    return this.visible;
  }

  // ─── Configuration ─────────────────────────────────────────────────────────

  setPlayerId(id: string): void {
    if (this.playerId === id) return;
    this.playerId = id;
    this._resetStateSubscriptions();
    this._updateHealth();
    this._updateAmmo();
  }

  getPlayerId(): string {
    return this.playerId;
  }

  setGameplaySystems(health: HealthSystemAdapter | null, weapons: WeaponSystemAdapter | null): void {
    this.health = health;
    this.weapons = weapons;
  }

  setDebugVisible(show: boolean): void {
    this.showDebug = show;
    if (this.debugEl) this.debugEl.style.display = show ? 'block' : 'none';
  }

  setTheme(theme: Partial<HUDTheme>): void {
    this.theme = { ...this.theme, ...theme };
    this._applyTheme();
  }

  setArchetypePresentation(archetype: TropicalHorrorArchetypeDefinition): void {
    this.archetypeName = archetype.displayName;
    this.archetypeTitle = archetype.title;
    this.theme = { ...DEFAULT_THEME, ...archetype.hudTheme };
    this._applyTheme();
  }

  // ─── Mode API ──────────────────────────────────────────────────────────────

  /** Switch the HUD rendering mode. Hides/shows layers accordingly. */
  setPlayerMode(mode: PlayerHUDMode): void {
    this._applyPlayerModeState(mode);
  }

  getPlayerMode(): PlayerHUDMode {
    return this.playerMode;
  }

  /**
   * Turn the crosshair off or on independently of the player mode.
   *
   * For the contexts that are not a mode of their own: an open menu, a scripted
   * beat, a cinematic. `setPlayerMode` remains the only thing that decides the
   * mode half — this only sets the other half.
   *
   * Writes the element directly as well as the flag, so the call takes effect
   * even when the mode is not changing: `setPlayerMode` early-outs on an
   * unchanged mode, and a caller that only wants the reticle hidden should not
   * have to also provoke a mode switch to get its write through.
   */
  setCrosshairVisible(visible: boolean): void {
    this.crosshairSuppressedExternally = !visible;
    if (!this.crosshairEl) return;
    this.crosshairEl.style.display = (visible && this.playerMode === 'play') ? '' : 'none';
  }

  /** Whether the crosshair is currently suppressed by a non-mode caller. */
  isCrosshairSuppressedExternally(): boolean {
    return this.crosshairSuppressedExternally;
  }

  /**
   * Set the reticle gap for this frame.
   *
   * The HUD does not compute spread: speed lives in `NetworkSyncSystem`, the
   * recoil impulse in `WeaponPresentationSystem`, and the CONE the weapon fires
   * has to come from the same number the player sees. The runtime owns that one
   * state and pushes the gap here; a HUD that derived its own would be a second
   * owner of the mapping and would drift the first time either side was tuned.
   */
  setCrosshairGapPx(gapPx: number): void {
    this.crosshairGapPx = Number.isFinite(gapPx)
      ? Math.max(0, gapPx)
      : DEFAULT_CROSSHAIR_SPREAD.baseGap;
  }

  /** The last gap written to the ticks, for diagnostics and tests. */
  getCrosshairSpreadPx(): number {
    return this.crosshairGapPx;
  }

  /**
   * Write the gap onto the four ticks.
   *
   * The ticks are positioned from the CENTRE of a 22 px box, so a gap of 4 puts
   * the inner end exactly where the original fixed reticle had it (offset 0).
   * A larger gap moves the tick outwards; the box does not clip (overflow is
   * visible), so a maxed reticle is allowed to exceed it.
   */
  private _applyCrosshairSpread(): void {
    const offset = 11 - this.crosshairGapPx - 7;
    const [top, bottom, left, right] = this.crosshairTicks;
    if (top) top.style.top = `${offset}px`;
    if (bottom) bottom.style.bottom = `${offset}px`;
    if (left) left.style.left = `${offset}px`;
    if (right) right.style.right = `${offset}px`;
  }

  /** Push live round data for the play-mode timer / round status. */
  setRoundState(timeRemainingMs: number, killLimit: number, kills: number, deaths: number, roundNumber: number = 0): void {
    if (this.isHordeModeActive) return; // horde manages its own HUD via hordeWaveState events
    this.roundTimeRemaining = timeRemainingMs / 1000;
    this.roundNumber = roundNumber;
    this.killLimit = killLimit;
    this.kills = kills;
    this.deaths = deaths;
    this._updatePlayLayer();
  }

  /** Set the name shown in spectator mode. */
  setSpectatingTarget(name: string): void {
    this.spectatingName = name;
    this._updateSpectatorBanner();
  }

  /** Set entity count shown in editor mode badge. */
  setEntityCount(count: number): void {
    this.entityCount = count;
    this._updateEditorBadge();
  }

  /** Set the local player's team ('none' | 'red' | 'blue'). */
  setTeam(team: 'none' | 'red' | 'blue'): void {
    this.team = team;
    this._updateTeamBar();
  }

  /** Set the local player's display name. */
  setPlayerName(name: string): void {
    this.playerName = name;
  }

  // ─── Per-frame update ──────────────────────────────────────────────────────

  update(deltaTime: number): void {
    if (!this.visible || !this.mounted) return;
    const dt = Math.min(deltaTime, 0.2);
    this.hudSyncAccumulator += dt;
    this.debugSyncAccumulator += dt;

    // FPS counter
    this.fpsTimer  += dt;
    this.frameCount++;
    if (this.fpsTimer >= 0.5) {
      this.fps        = Math.round(this.frameCount / this.fpsTimer);
      this.fpsTimer   = 0;
      this.frameCount = 0;
    }

    // Tick round timer in play mode
    if (this.playerMode === 'play' && this.roundTimeRemaining > 0) {
      this.roundTimeRemaining = Math.max(0, this.roundTimeRemaining - dt);
    }

    if (this.hudSyncAccumulator >= 0.1) {
      this.hudSyncAccumulator = 0;
      if (this.playerMode === 'play' && this.roundTimeRemaining >= 0) {
        this._updatePlayLayer();
      }
      if (this.playerMode === 'play' || this.playerMode === 'spectator') {
        this._updateHealth();
        this._updateAmmo();
        this._updateMana();
        this._updateSatchel();
      }
    }

    if (this.debugSyncAccumulator >= 0.25) {
      this.debugSyncAccumulator = 0;
      this._updateDebug();
    }

    this._tickDamageFlash(dt);
    this._tickNotification(dt);
    // The reticle breathes with movement and recoil. Applied even outside play
    // mode so the tick geometry is never left at the DOM default; the element
    // itself is hidden by the mode rules.
    this._applyCrosshairSpread();
  }

  // ─── Manual data pushes ────────────────────────────────────────────────────

  /** Flash a red vignette to indicate the player took damage. */
  flashDamage(intensity: number = 1): void {
    this.damageFlashTimer = 0.35 * intensity;
    if (this.damageFlashEl) {
      this.damageFlashEl.style.opacity = String(Math.min(1, intensity));
      this.damageFlashEl.style.display = 'block';
    }
  }

  /** Show a temporary notification message (kill, pickup, etc.). */
  showNotification(text: string, durationSeconds: number = 3): void {
    if (!this.notificationEl) return;
    this.notificationEl.textContent = text;
    this.notificationEl.style.opacity = '1';
    this.notificationTimer = durationSeconds;
  }

  /**
   * Says pickup outcomes out loud, in the notification line.
   *
   * Subscribed rather than called, because the pickup chain lives in the inventory
   * stack and this system is constructed later and may not exist at all — the
   * dependency has to be optional in both directions. Without a subscriber here
   * every refusal along that chain (no room, too far, someone else took it) is a
   * `console.warn` and nothing the player can see, which is what makes a broken
   * pickup indistinguishable from a player mistake.
   */
  private subscribePickupFeedback(): void {
    this.unsubs.push(
      gameBus.on('itemPickedFeedback', ({ ok, itemId, quantity, reason }) => {
        if (ok) {
          const label = itemId.length > 0 ? itemId.replace(/_/g, ' ') : t('hud.itemFallback');
          this.showNotification(
            t('hud.pickupGain', { count: quantity > 1 ? quantity : 1, item: label }),
            1.5,
          );
          return;
        }
        // Longer than a pickup message, because a refusal is the case where the
        // player is looking for an explanation.
        this.showNotification(reason ?? t('hud.pickupRefused'), 3);
      }),
    );
  }

  /** Update the multiplayer/team player list. */
  setPlayerList(players: Array<{ name: string; hp: number; team?: number }>): void {
    if (!this.playerListEl) return;
    // Rebuilt with DOM nodes, not `innerHTML`.
    //
    // `name` is a network-supplied string. Interpolated into markup, a player
    // called `<img src=x onerror=…>` executes on every client that has the
    // scoreboard open. The same list is also cheaper to update as textContent
    // than as a parsed HTML string, which matters because it is rewritten
    // whenever a player's health changes.
    this.playerListEl.textContent = '';
    for (const p of players) {
      const row = this._el('div', {
        display: 'flex',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: OGUI_SPACE.sm,
        margin: '1px 0',
      });

      const name = this._el('div', {
        fontSize: '10px', letterSpacing: '0.5px',
        color: this.theme.text,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      });
      name.textContent = p.name;

      const hpColor = p.hp > 60 ? this.theme.healthFull : p.hp > 30 ? this.theme.healthMid : this.theme.healthLow;
      const hp = this._el('div', {
        fontSize: '9px', color: hpColor,
        fontVariantNumeric: 'tabular-nums',
        flex: '0 0 auto',
      });
      hp.textContent = `${p.hp}`;

      row.appendChild(name);
      row.appendChild(hp);
      this.playerListEl.appendChild(row);
    }
  }

  setDebugInfo(info: Record<string, string | number>): void {
    if (!this.debugEl || !this.showDebug) return;
    // Same reasoning as the player list: keys come from callers that build
    // their info objects out of entity ids and event names, none of which are
    // guaranteed markup-free.
    this.debugEl.textContent = '';
    const fps = this._el('div', { color: this.theme.accent });
    fps.textContent = t('hud.fps', { fps: this.fps });
    this.debugEl.appendChild(fps);
    for (const [key, value] of Object.entries(info)) {
      const line = this._el('div', { color: this.theme.text });
      line.textContent = `${key}: ${value}`;
      this.debugEl.appendChild(line);
    }
  }

  upsertRuntimePanel(panelId: string, panel: HUDRuntimePanelDefinition): void {
    this.runtimePanelDefinitions.set(panelId, panel);
    this._renderRuntimePanel(panelId, panel);
  }

  removeRuntimePanel(panelId: string): void {
    this.runtimePanelDefinitions.delete(panelId);
    const panelEl = this.runtimePanelElements.get(panelId);
    if (panelEl) {
      panelEl.remove();
      this.runtimePanelElements.delete(panelId);
    }
  }

  clearRuntimePanels(): void {
    for (const panelEl of this.runtimePanelElements.values()) {
      panelEl.remove();
    }
    this.runtimePanelElements.clear();
    this.runtimePanelDefinitions.clear();
  }

  // ─── DOM building ──────────────────────────────────────────────────────────

  /**
   * Pin a panel to a corner, and remember how.
   *
   * The second half is the point: a language change can mirror the corners,
   * and a panel that was pinned once and never re-pinned would stay on the
   * wrong side for the rest of the session.
   */
  private _anchorPanel(el: HTMLElement, anchor: PanelAnchor): void {
    anchorPanel(el, anchor, this.hudScale);
    this.anchorAppliers.push(() => anchorPanel(el, anchor, this.hudScale));
  }
  private _buildDOM(): void {
    const theme = this.theme;
    // The anchor list is rebuilt with the DOM: a stale closure would keep
    // positioning an element that is no longer in the document.
    this.anchorAppliers.length = 0;

    // Root container
    this.root = this._el('div', {
      position: 'fixed', inset: '0', pointerEvents: 'none',
      zIndex: '1000', fontFamily: OGUI.font,
      display: 'none', userSelect: 'none',
    });

    this.atmosphereEl = this._el('div', {
      position: 'absolute', inset: '0', background: theme.atmosphere,
      opacity: '1', mixBlendMode: 'screen',
    });
    this.root.appendChild(this.atmosphereEl);

    // ── Damage flash vignette
    this.damageFlashEl = this._el('div', {
      position: 'absolute', inset: '0',
      background: `radial-gradient(ellipse at center, transparent 40%, ${theme.damageFlash} 100%)`,
      opacity: '0', display: 'none', transition: 'opacity 0.08s',
    });
    this.root.appendChild(this.damageFlashEl);

    // ── Crosshair
    //
    // Was a 12px circle with a 1px border. At 100% zoom that reads as a smudge
    // that covers whatever you are aiming at, and it gives no centre reference,
    // which is the one thing a crosshair exists for. It is now four ticks
    // around a gap, plus a centre dot: the target stays visible and the eye
    // still gets an exact centre.
    this.crosshairEl = this._el('div', {
      position: 'absolute', top: '50%', left: '50%',
      transform: 'translate(-50%, -50%)',
      width: '22px', height: '22px',
      pointerEvents: 'none',
    });
    this.crosshairEl.id = '_hud_crosshair';

    const tick = (partial: Partial<CSSStyleDeclaration>): void => {
      const el = this._el('div', {
        position: 'absolute',
        background: theme.crosshair,
        boxShadow: `0 0 3px ${theme.shadow}`,
        ...partial,
      });
      this.crosshairEl?.appendChild(el);
      this.crosshairTicks.push(el);
    };

    // 1px ticks, 7px long, held 4px clear of the centre dot.
    tick({ top: '0', left: '50%', width: '1px', height: '7px', transform: 'translateX(-50%)' });
    tick({ bottom: '0', left: '50%', width: '1px', height: '7px', transform: 'translateX(-50%)' });
    tick({ left: '0', top: '50%', height: '1px', width: '7px', transform: 'translateY(-50%)' });
    tick({ right: '0', top: '50%', height: '1px', width: '7px', transform: 'translateY(-50%)' });

    // Centre dot, dimmer than the ticks so it never hides the target.
    this.crosshairEl.appendChild(this._el('div', {
      position: 'absolute', top: '50%', left: '50%',
      width: '2px', height: '2px',
      background: theme.crosshair,
      opacity: '0.65',
      transform: 'translate(-50%, -50%)',
    }));

    this.root.appendChild(this.crosshairEl);

    // ── Bottom-left: health
    const healthArea = this._el('div', {
      position: 'absolute',
      // Row, not column: the orb dock (below) sits LEFT of the bars column.
      // The column layout the dock was first appended into made the panel
      // ~175px tall, straight through the quest button's corner — the row
      // keeps the whole panel under ~90px tall.
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      gap: '10px',
      padding: `${OGUI_SPACE.sm} ${OGUI_SPACE.md} ${OGUI_SPACE.md}`,
      background: theme.panel,
      border: `1px solid ${theme.border}`,
      borderRadius: OGUI_RADIUS.none,
      boxShadow: PANEL_BOX_SHADOW,
      minWidth: '168px',
    });    this._anchorPanel(healthArea, 'bottomLeft');
    this.healthAreaEl = healthArea;
    healthArea.dataset['hud'] = 'health';

    this.archetypeBadgeEl = this._el('div', {
      color: theme.accent,
      fontSize: '9px',
      letterSpacing: '2px',
      lineHeight: '1.4',
      marginBottom: OGUI_SPACE.sm,
      textTransform: 'uppercase',
      display: 'none',
    });
    healthArea.appendChild(this.archetypeBadgeEl);

    // The number and the bar read together, so the label sits on one line
    // beside the value rather than above it — one line saved on the smallest
    // element that is already carrying two numbers and a bar.
    const hpHeader = this._el('div', {
      display: 'flex',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: OGUI_SPACE.sm,
      marginBottom: OGUI_SPACE.xs,
    });

    const hpLabel = this._el('div', labelStyle(theme.accent));
    hpLabel.textContent = t('hud.health');
    hpHeader.appendChild(hpLabel);
    // `id` follows the other `_hud_*` anchors: the caption is the one piece of
    // the HUD a language test can point at from outside.
    hpLabel.id = '_hud_health_label';
    // Kept so a language change can re-label the bar: the label is TEXT, and
    // a bar that says "Health" in every language is a bar that was never
    // localised at all.
    this.healthLabelEl = hpLabel;

    this.healthText = this._el('div', {
      color: theme.text, fontSize: '15px', fontWeight: 'bold',
      lineHeight: '1', letterSpacing: '0.5px',
      fontVariantNumeric: 'tabular-nums',
    });
    this.healthText.textContent = '100';
    hpHeader.appendChild(this.healthText);
    healthArea.appendChild(hpHeader);

    this.healthBar = this._el('div', {
      width: '148px', height: '6px', background: theme.background,
      border: `1px solid ${theme.border}`, position: 'relative',
      borderRadius: OGUI_RADIUS.sm,
      overflow: 'hidden',
    });
    this.healthFill = this._el('div', {
      position: 'absolute', top: '0', left: '0',
      height: '100%', width: '100%',
      background: theme.healthFull, transition: `width ${OGUI_MOTION.fast} linear, background ${OGUI_MOTION.base} ${OGUI_MOTION.ease}`,
    });
    this.healthBar.appendChild(this.healthFill);
    healthArea.appendChild(this.healthBar);

    this.shieldBar = this._el('div', {
      width: '148px', height: '3px', background: theme.background,
      border: `1px solid ${theme.border}`, position: 'relative',
      marginTop: OGUI_SPACE.xxs,
      borderRadius: OGUI_RADIUS.sm,
      overflow: 'hidden',
    });
    this.shieldFill = this._el('div', {
      position: 'absolute', top: '0', left: '0',
      height: '100%', width: '0%',
      background: '#22a6d9',
      transition: `width ${OGUI_MOTION.fast} linear, opacity ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}`,
      opacity: '0',
    });
    this.shieldBar.appendChild(this.shieldFill);
    // Re-attached: the dock diff below replaced this append with the dock
    // construction, leaving the shield bar built but never in the document.
    healthArea.appendChild(this.shieldBar);

    // ── RPG dock: glass orb + gothic console (HUD rewrite) ──
    // Round liquid orbs float in the corners: health here at bottom-left,
    // mana mirrored at bottom-right in the ammo panel (see below — it used
    // to sit beside health in this dock, which crowded the left panel and
    // put both orbs on the same side of the screen). The orbs are pure
    // glass: only their inner liquid fill animates, so the theme restyle
    // must not paint them into square boxes.
    this.rpgDockEl = this._el('div', {
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      padding: '4px 12px',
      background: 'linear-gradient(180deg, #17131a 0%, #0a0810 100%)',
      border: '1px solid #4a3a2a',
      borderTop: '2px solid #7a5a2e',
      borderRadius: '6px',
      boxShadow: '0 6px 18px rgba(0,0,0,0.7), inset 0 0 12px rgba(0,0,0,0.8)',
      fontFamily: 'Georgia, "Times New Roman", serif',
      textTransform: 'uppercase',
      letterSpacing: '1px',
    });

    const makeOrb = (liquidColor: string, label: string): { orb: HTMLDivElement; liquid: HTMLDivElement; labelEl: HTMLDivElement } => {
      const orb = this._el('div', {
        position: 'relative',
        width: '46px',
        height: '46px',
        borderRadius: '50%',
        background: 'radial-gradient(circle at 32% 28%, #ffffff22 0%, #00000066 70%)',
        border: '2px solid #8a6a3a',
        boxShadow: 'inset 0 0 10px rgba(0,0,0,0.9), 0 0 8px rgba(226,184,87,0.25)',
        overflow: 'hidden',
        flexShrink: '0',
      });
      const liquid = this._el('div', {
        position: 'absolute',
        left: '0', right: '0', bottom: '0',
        height: '100%',
        background: liquidColor,
        transition: 'height 0.18s linear',
      });
      orb.appendChild(liquid);

      const cap = this._el('div', {
        position: 'absolute',
        left: '0', right: '0', bottom: '-1px',
        height: '4px',
        background: 'rgba(255,255,255,0.12)',
        borderTop: '1px solid rgba(0,0,0,0.6)',
      });
      orb.appendChild(cap);

      const labelEl = this._el('div', {
        color: '#c8b48a',
        fontSize: '8px',
        letterSpacing: '1px',
        textAlign: 'center',
        lineHeight: '1',
      });
      labelEl.textContent = label;
      // The label was built here and dropped on the floor — returned now so
      // the wrap below can actually mount it under the orb.
      return { orb, liquid, labelEl };
    };

    const healthOrb = makeOrb('linear-gradient(180deg, #c22b3a 0%, #7a1018 100%)', t('hud.health'));
    const manaOrb = makeOrb('linear-gradient(180deg, #2b6fd6 0%, #10205c 100%)', t('hud.mana'));
    this.healthOrbLiquidEl = healthOrb.liquid;
    this.manaOrbLiquidEl = manaOrb.liquid;

    // Health orb lives in this dock (bottom-left). The mana wrap is built
    // here beside it — one makeOrb call-site pair, one liquid pair — but
    // MOUNTED in the bottom-right ammo panel when that panel is built
    // below, mirroring health at the opposite corner.
    const manaWrap = this._el('div', { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' });
    manaWrap.appendChild(manaOrb.orb);
    manaWrap.appendChild(manaOrb.labelEl);
    const healthWrap = this._el('div', { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' });
    healthWrap.appendChild(healthOrb.orb);
    healthWrap.appendChild(healthOrb.labelEl);
    this.rpgDockEl.appendChild(healthWrap);

    // A gothic console strip under the orbs.
    const gothicStrip = this._el('div', {
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: '3px',
      padding: '4px 8px',
      background: 'linear-gradient(180deg, #1b1410 0%, #08060a 100%)',
      border: '1px solid #4a3a2a',
      borderRadius: '4px',
      boxShadow: 'inset 0 0 8px rgba(0,0,0,0.9)',
    });
    const stripLabel = this._el('div', {
      color: '#b99b6a',
      fontSize: '8px',
      letterSpacing: '2px',
      lineHeight: '1',
    });
    stripLabel.textContent = 'APOTHIA';
    const stripBar = this._el('div', {
      // `position:relative` is load-bearing: stripFill is absolutely
      // positioned, and without it the fill anchors to the nearest
      // positioned ANCESTOR instead of this bar.
      position: 'relative',
      width: '90px', height: '4px',
      background: 'rgba(0,0,0,0.6)',
      border: '1px solid #5c4b2e',
      borderRadius: '2px',
      overflow: 'hidden',
    });
    const stripFill = this._el('div', {
      position: 'absolute', top: '0', left: '0',
      height: '100%', width: '100%',
      background: 'linear-gradient(180deg, #d8b06a 0%, #8a6a3a 100%)',
    });
    stripBar.appendChild(stripFill);
    gothicStrip.appendChild(stripLabel);
    gothicStrip.appendChild(stripBar);

    // HUD-003 XP bar (centre-bottom) lives above the 5 gold slots, per HUD-001.
    const xpBarEl = this.xpBar;
    if (xpBarEl) {
      xpBarEl.style.bottom = '88px';
    }

    // ORBS LEFT, BARS RIGHT. The badge/header/bars were appended to
    // healthArea (a column) above; reparent them into one bars column so
    // the row layout (see healthArea) puts the dock beside them instead of
    // stacked under them. appendChild MOVES a node, so nothing is cloned
    // or duplicated — and the gothic strip rides at the bars column's foot
    // rather than adding a third full-width row of height.
    const barsWrap = this._el('div', {
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
      flex: '1 1 auto',
    });
    for (const panel of [this.archetypeBadgeEl, hpHeader, this.healthBar, this.shieldBar]) {
      if (panel) barsWrap.appendChild(panel);
    }
    barsWrap.appendChild(gothicStrip);
    healthArea.appendChild(this.rpgDockEl);
    healthArea.appendChild(barsWrap);

    this.root.appendChild(healthArea);

    // ── Bottom-right: ammo + weapon name
    const ammoArea = this._el('div', {
      position: 'absolute',
      // Column, hug right edge so the mana orb mirrors the health orb in
      // the bottom-left dock. `alignItems:flex-end` right-aligns every
      // child; `textAlign:right` alone cannot position block children.
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'flex-end',
      padding: `${OGUI_SPACE.sm} ${OGUI_SPACE.md} ${OGUI_SPACE.md}`,
      background: theme.panel,
      border: `1px solid ${theme.border}`,
      borderRadius: OGUI_RADIUS.none,
      boxShadow: PANEL_BOX_SHADOW,
      minWidth: '132px',
    });    this._anchorPanel(ammoArea, 'bottomRight');
    this.ammoAreaEl = ammoArea;
    ammoArea.dataset['hud'] = 'ammo';

    // Mana orb, bottom-right corner — the mirror of the health orb in the
    // bottom-left dock. Hug the right edge (the panel is block layout with
    // right-aligned text, so a fit-content wrap with auto left margin lands
    // it there without a flex container). Liquid height is driven by
    // _updateMana like the text below it.
    manaWrap.style.marginLeft = 'auto';
    manaWrap.style.width = 'fit-content';
    ammoArea.appendChild(manaWrap);

    this.weaponNameEl = this._el('div', {
      color: theme.accent, fontSize: '9px', letterSpacing: '2px',
      lineHeight: '1', marginBottom: OGUI_SPACE.xs,
      textTransform: 'uppercase',
    });
    this.weaponNameEl.textContent = '';
    ammoArea.appendChild(this.weaponNameEl);

    // Magazin and reserve are two different facts: one is what you can shoot
    // right now, the other is what is left to reload into it. They used to be
    // one string joined by " / " at the same weight, so the number you act on
    // was as quiet as the number you cannot. Split: magazine large, reserve
    // small and dim, with the separator left as whitespace.
    this.ammoEl = this._el('div', {
      color: theme.text, fontSize: '20px', fontWeight: 'bold',
      lineHeight: '1', letterSpacing: '1px',
      fontVariantNumeric: 'tabular-nums',
    });
    this.ammoEl.textContent = '∞';
    ammoArea.appendChild(this.ammoEl);

    this.ammoReserveEl = this._el('div', {
      color: theme.text, fontSize: '10px', letterSpacing: '0.5px',
      lineHeight: '1', marginTop: '3px',
      fontVariantNumeric: 'tabular-nums',
      opacity: '0.6',
    });
    this.ammoReserveEl.textContent = '';
    ammoArea.appendChild(this.ammoReserveEl);

    this.reloadingEl = this._el('div', {
      color: theme.healthLow, fontSize: '9px', letterSpacing: '3px',
      marginTop: OGUI_SPACE.xs, display: 'none',
      textTransform: 'uppercase',
    });
    this.reloadingEl.textContent = t('hud.reloading');
    ammoArea.appendChild(this.reloadingEl);

    // ── Mana bar (bottom-right, under ammo; only visible when a skill tome is active)
    this.manaLabelEl = this._el('div', {
      color: '#9b6bff', fontSize: '9px', letterSpacing: '2px',
      lineHeight: '1', marginTop: '4px', textTransform: 'uppercase',
      display: 'none',
    });
    this.manaLabelEl.textContent = t('hud.mana');
    ammoArea.appendChild(this.manaLabelEl);

    this.manaEl = this._el('div', {
      color: '#c084ff', fontSize: '15px', fontWeight: 'bold',
      lineHeight: '1', fontVariantNumeric: 'tabular-nums',
      display: 'none',
    });
    this.manaEl.textContent = '0 / 0';
    ammoArea.appendChild(this.manaEl);

    // ── Satchel fill bar (bottom-right, under mana; shows backpack fill level)
    this.satchelLabelEl = this._el('div', {
      color: theme.text, fontSize: '8px', letterSpacing: '1px',
      lineHeight: '1', marginTop: '4px', textTransform: 'uppercase',
      display: 'none',
    });
    this.satchelLabelEl.id = '_hud_satchel_label';
    this.satchelLabelEl.textContent = t('hud.satchel');
    ammoArea.appendChild(this.satchelLabelEl);

    this.satchelBarEl = this._el('div', {
      background: 'rgba(120,150,200,0.15)', border: `1px solid ${theme.border}`,
      borderRadius: OGUI_RADIUS.sm, height: '6px', width: '60px',
      marginTop: '2px', overflow: 'hidden', display: 'none',
    });
    this.satchelBarEl.id = '_hud_satchel_bar';
    ammoArea.appendChild(this.satchelBarEl);

    this.satchelFillEl = this._el('div', {
      background: theme.accent, height: '100%', width: '0%',
      transition: 'width 0.2s',
    });
    this.satchelFillEl.id = '_hud_satchel_fill';
    this.satchelBarEl.appendChild(this.satchelFillEl);

    this.satchelTextEl = this._el('div', {
      color: theme.text, fontSize: '9px', letterSpacing: '0.5px',
      lineHeight: '1', marginTop: '2px', fontVariantNumeric: 'tabular-nums',
      display: 'none',
    });
    this.satchelTextEl.id = '_hud_satchel_text';
    this.satchelTextEl.textContent = '0 / 0';
    ammoArea.appendChild(this.satchelTextEl);

    this.root.appendChild(ammoArea);

    // ── Top-left: debug
    this.debugEl = this._el('div', {
      position: 'absolute',
      color: theme.text, fontSize: '10px', lineHeight: '1.5',
      background: theme.panel, padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.sm}`,
      border: `1px solid ${theme.border}`,
      borderRadius: OGUI_RADIUS.none,
      fontFamily: OGUI.font,
      fontVariantNumeric: 'tabular-nums',
      display: this.showDebug ? 'block' : 'none',
      boxShadow: PANEL_BOX_SHADOW,
    });
    // Sits BELOW the editor badge rather than on top of it: both are
    // top-left, and the badge is the one that must never be covered.
    //
    // The side is the INLINE side, so it mirrors with the language: the
    // debug panel belongs on the side the text starts on.
    const debugEl = this.debugEl;
    const applyDebugAnchor = (): void => {
      const sides = inlineSides();
      Object.assign(debugEl.style, {
        top: scaleCssText(HUD_GUTTER_STACK, this.hudScale) as string,
        [sides.start]: scaleCssText(HUD_GUTTER, this.hudScale) as string,
        [sides.end]: '',
      });
    };
    this.anchorAppliers.push(applyDebugAnchor);
    applyDebugAnchor();
    this.debugEl.textContent = t('hud.fps', { fps: '--' });
    this.root.appendChild(this.debugEl);

    // ── Top-right: player list
    this.playerListEl = this._el('div', {
      position: 'absolute',
      minWidth: '120px',
      // Bounded, and the bound is a layout contract rather than taste.
      //
      // The top-right corner is budgeted from the right edge: 14px HUD gutter
      // + 150px roster + 12px gap + the ADMIN button. `AdminPanelUI` pins that
      // button at `right:176px`, which only stays true if this panel cannot
      // grow past 150px — the button is z 9220 against the HUD's 1000, so an
      // unbounded roster would slide back underneath it and lose its top rows
      // to an opaque box. Names are already `text-overflow:ellipsis`; they just
      // had no width to ellipsize against, because a shrink-to-fit box is
      // always exactly as wide as its longest name.
      //
      // `border-box` so the 150px above IS the footprint a fixed `right`
      // offset has to clear: content-box would make it 150 + 12 padding +
      // 2 border = 164px and quietly eat the gap.
      maxWidth: '150px',
      boxSizing: 'border-box',
      background: theme.panel,
      padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.sm}`,
      border: `1px solid ${theme.border}`,
      borderRadius: OGUI_RADIUS.none,
      fontFamily: OGUI.font,
      boxShadow: PANEL_BOX_SHADOW,
    });    this._anchorPanel(this.playerListEl, 'topRight');
    // Named like the other `_hud_*` anchors so the corner budget can be asserted
    // from outside — `test/client/engine/ui/HUDCornerBudget.test.ts` reads this
    // element and the ADMIN button together, because a budget only held by two
    // independent comments is a budget held by neither.
    this.playerListEl.id = '_hud_playerlist';
    // The list grows downward, so it must never reach the top edge.
    Object.assign(this.playerListEl.style, { maxHeight: '46vh', overflowY: 'auto' });
    this.playerListEl.classList.add('ogui-scroll');
    this.root.appendChild(this.playerListEl);

    this.runtimePanelHostEl = this._el('div', {
      position: 'absolute',
      width: '280px',
      maxHeight: '60vh',
      overflowY: 'auto',
      display: 'flex',
      flexDirection: 'column',
      gap: OGUI_SPACE.sm,
      pointerEvents: 'none',
    });
    // Below the player list, which is what occupies the top-right corner.
    const runtimePanelHostEl = this.runtimePanelHostEl;
    const applyRuntimePanelAnchor = (): void => {
      const sides = inlineSides();
      Object.assign(runtimePanelHostEl.style, {
        top: scaleCssText(HUD_GUTTER_STACK, this.hudScale) as string,
        [sides.end]: scaleCssText(HUD_GUTTER, this.hudScale) as string,
        [sides.start]: '',
      });
    };
    this.anchorAppliers.push(applyRuntimePanelAnchor);
    applyRuntimePanelAnchor();
    this.root.appendChild(this.runtimePanelHostEl);

    // ── Centre-top: notification
    //
    // It had no panel behind it, so a white notification over a bright scene
    // was genuinely unreadable — and textShadow was the only thing carrying it.
    // It gets the same panel treatment as everything else now, plus a slide-in
    // so an appearing message registers as an event.
    this.notificationEl = this._el('div', {
      position: 'absolute',
      color: theme.notification, fontSize: '12px', fontWeight: 'bold',
      letterSpacing: '2px',
      textShadow: `0 1px 2px rgba(0,0,0,0.9)`,
      opacity: '0', transition: `opacity ${OGUI_MOTION.base} ${OGUI_MOTION.ease}`,
      textAlign: 'center', fontFamily: OGUI.font,
      padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.md}`,
      background: theme.panel,
      border: `1px solid ${theme.border}`,
      borderRadius: OGUI_RADIUS.none,
      boxShadow: PANEL_BOX_SHADOW,
      pointerEvents: 'none',
      maxWidth: 'min(520px, 60vw)',
    });    this._anchorPanel(this.notificationEl, 'centerTop');
    this.root.appendChild(this.notificationEl);

    // ── Play layer: round timer + kills (top-centre)
    this.playLayerEl = this._el('div', {
      position: 'absolute',
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      gap: '2px', pointerEvents: 'none',
    });    this._anchorPanel(this.playLayerEl, 'topCenter');
    const timerEl = this._el('div', {
      color: theme.text, fontSize: '16px', fontWeight: 'bold',
      letterSpacing: '4px',
      textShadow: `0 1px 3px rgba(0,0,0,0.9)`,
      fontFamily: OGUI.font,
      fontVariantNumeric: 'tabular-nums',
    });
    this.timerEl = timerEl;
    timerEl.id = '_hud_timer';
    this.playLayerEl.appendChild(timerEl);

    const roundInfoEl = this._el('div', {
      color: theme.accent, fontSize: '11px', fontWeight: 'bold',
      letterSpacing: '2px', textShadow: `0 1px 2px rgba(0,0,0,0.9)`,
      fontFamily: OGUI.font,
    });
    this.roundInfoEl = roundInfoEl;
    roundInfoEl.id = '_hud_roundinfo';
    this.playLayerEl.appendChild(roundInfoEl);

    const enemyInfoEl = this._el('div', {
      color: theme.text, fontSize: '10px', letterSpacing: '2px',
      textShadow: `0 1px 2px rgba(0,0,0,0.9)`,
      fontFamily: OGUI.font,
    });
    this.enemyInfoEl = enemyInfoEl;
    enemyInfoEl.id = '_hud_enemyinfo';
    this.playLayerEl.appendChild(enemyInfoEl);

    this.root.appendChild(this.playLayerEl);

    // ── Editor badge: top-left mode indicator
    this.editorBadgeEl = this._el('div', {
      position: 'absolute',
      background: theme.panel, border: `1px solid ${theme.border}`,
      color: theme.accent, fontSize: '10px', letterSpacing: '2px',
      padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.md}`,
      fontFamily: OGUI.font,
      textTransform: 'uppercase',
      display: 'none',
      boxShadow: PANEL_BOX_SHADOW,
    });    this._anchorPanel(this.editorBadgeEl, 'topLeft');

    const badgeHeading = this._el('div', { letterSpacing: '2px' });
    badgeHeading.textContent = t('hud.editorMode');
    this.editorBadgeEl.appendChild(badgeHeading);
    // Kept for the language change: the badge's heading is text, and it is
    // rebuilt nowhere else.
    this.editorBadgeHeadingEl = badgeHeading;

    this.editorEntityCountEl = this._el('div', {
      color: theme.text, fontSize: '10px', letterSpacing: '1px',
    });
    // `id` is kept: `_updateEditorBadge` looks the count up by it, and an
    // external debug hook may too.
    this.editorEntityCountEl.id = '_hud_entcount';
    this.editorBadgeEl.appendChild(this.editorEntityCountEl);

    this.root.appendChild(this.editorBadgeEl);

    // ── Spectator banner: centre-top below notification
    this.spectatorBannerEl = this._el('div', {
      position: 'absolute',
      background: theme.panel, border: `1px solid ${theme.border}`,
      color: theme.text, fontSize: '11px', letterSpacing: '2px',
      padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.lg}`,
      textAlign: 'center',
      textTransform: 'uppercase',
      fontFamily: OGUI.font, display: 'none',
      boxShadow: PANEL_BOX_SHADOW,
    });    this._anchorPanel(this.spectatorBannerEl, 'centerTop');
    this.root.appendChild(this.spectatorBannerEl);

    // ── Team bar: coloured accent line above health bar
    this.teamBarEl = this._el('div', {
      position: 'absolute',
      width: '168px', height: '2px',
      background: 'transparent',
      transition: `background ${OGUI_MOTION.base} ${OGUI_MOTION.ease}`,
    });
    // Directly above the health panel, matching its width and its left gutter.
    const teamBarEl = this.teamBarEl;
    const applyTeamBarAnchor = (): void => {
      const sides = inlineSides();
      Object.assign(teamBarEl.style, {
        bottom: scaleCssText('86px', this.hudScale) as string,
        [sides.start]: scaleCssText(HUD_GUTTER, this.hudScale) as string,
        [sides.end]: '',
      });
    };
    this.anchorAppliers.push(applyTeamBarAnchor);
    applyTeamBarAnchor();
    this.root.appendChild(this.teamBarEl);

    // ── Centre-bottom: XP bar (current/max for the level, HUD-003)
    this.xpBar = this._el('div', {
      position: 'fixed', bottom: '88px', left: '50%',
      transform: 'translateX(-50%)',
      display: 'flex', flexDirection: 'column',
      alignItems: 'center', gap: '4px',
    });
    this.xpText = this._el('div', {
      color: OGUI.textSec, fontSize: '9px', letterSpacing: '1px',
      fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
    });
    this.xpText.textContent = '';
    this.xpBar.appendChild(this.xpText);
    const xpTrack = this._el('div', {
      width: '200px', height: '4px', background: theme.background,
      border: `1px solid ${OGUI.borderDim}`, borderRadius: OGUI_RADIUS.sm,
      overflow: 'hidden', position: 'relative',
    });
    this.xpFill = this._el('div', {
      position: 'absolute', top: '0', left: '0',
      height: '100%', width: '0%', background: XP_BAR_FILL,
      transition: `width ${OGUI_MOTION.base} ${OGUI_MOTION.ease}`,
    });
    xpTrack.appendChild(this.xpFill);
    this.xpBar.appendChild(xpTrack);
    this.root.appendChild(this.xpBar);

    document.body.appendChild(this.root);

    for (const [panelId, panel] of this.runtimePanelDefinitions.entries()) {
      this._renderRuntimePanel(panelId, panel);
    }

    // Apply initial mode
    this._applyTheme();
    this._applyMode();
  }

  // ─── Private update helpers ────────────────────────────────────────────────

  private _updateHealth(): void {
    if (!this.healthFill || !this.healthText) return;

    const stateHp = this._readNumber(`health.${this.playerId}.hp`);
    const stateMaxHp = this._readNumber(`health.${this.playerId}.maxHp`);
    const stateShield = this._readNumber(`health.${this.playerId}.shield`);
    const stateMaxShield = this._readNumber(`health.${this.playerId}.maxShield`);

      // Prefer live HealthSystem adapter data; fall back to state (which may be stale from DODStateBridge)
      const adapterHp = this.health ? this.health.getHp(this.playerId) : null;
      const hp = (adapterHp !== null && adapterHp > 0) ? Math.round(adapterHp) : (stateHp ?? 0);
      const adapterHpFraction = this.health?.getHpFraction(this.playerId) ?? 0;
      const inferredMaxHp = adapterHpFraction > 0 ? hp / adapterHpFraction : hp;
      const resolvedMaxHp = (adapterHp !== null && adapterHp > 0 && adapterHpFraction > 0)
        ? inferredMaxHp
        : (stateMaxHp ?? inferredMaxHp ?? 100);
      const maxHp = Math.max(1, Math.round(resolvedMaxHp));
      const frac = Math.max(0, Math.min(1, hp / maxHp));
      const adapterShield = this.health ? this.health.getShield(this.playerId) : null;
      const shield = adapterShield !== null ? Math.round(adapterShield) : (stateShield ?? 0);
      const adapterMaxShield = this.health ? this.health.getMaxShield(this.playerId) : null;
      const maxShield = Math.max(0, Math.round(
        (adapterMaxShield !== null && adapterMaxShield > 0) ? adapterMaxShield : (stateMaxShield ?? 0)
      ));
    const shieldFrac = maxShield > 0
      ? Math.max(0, Math.min(1, shield / maxShield))
      : (this.health?.getShieldFraction(this.playerId) ?? 0);

    this.healthFill.style.width = `${Math.max(0, frac * 100)}%`;
    if (this.healthOrbLiquidEl) {
      this.healthOrbLiquidEl.style.height = `${Math.max(0, frac * 100)}%`;
    }
    // Bare numbers. The value now sits beside a "Health" label in the same
    // panel, so the "HP" prefix repeated the label instead of clarifying it —
    // and with a shield the line grew to "HP 84  SH 12", which is three chunks
    // of chrome around two digits. Shield is rendered as a suffix only when
    // there is one, because an absent shield line costs nothing and a
    // "SH 0" line costs a glance.
    this.healthText.textContent = maxShield > 0 ? `${Math.round(hp)} / ${Math.round(maxHp)}  +${Math.round(shield)}` : `${Math.round(hp)} / ${Math.round(maxHp)}`;

    if (this.shieldFill) {
      this.shieldFill.style.width = `${Math.max(0, shieldFrac * 100)}%`;
      this.shieldFill.style.opacity = maxShield > 0 ? '1' : '0';
    }
    if (this.shieldBar) {
      this.shieldBar.style.display = maxShield > 0 ? '' : 'none';
    }

    let color = this.theme.healthFull;
    if (frac < 0.5) color = this.theme.healthMid;
    if (frac < CRITICAL_HP_FRACTION) color = this.theme.healthLow;
    this.healthFill.style.background = color;
    this.healthText.style.color      = color;

    // Critical HP pulses.
    //
    // The colour already says "you are nearly dead", but a static red bar is
    // easy to stop noticing in a fight. The pulse is the only animation on the
    // HUD that runs unprompted, so it is deliberately dim and slow — and the
    // stylesheet neutralises it entirely under `prefers-reduced-motion`.
    //
    // Toggled by CLASS, not by an inline `animation` string, so the motion
    // media query can cancel it and so the style is not re-parsed every frame.
    const isCritical = frac < CRITICAL_HP_FRACTION;
    if (isCritical !== this.healthIsCritical) {
      this.healthIsCritical = isCritical;
      this.healthBar?.classList.toggle('ogui-critical', isCritical);
    }
  }

  private _updateAmmo(): void {
    if (!this.weapons || !this.ammoEl) return;

    // Hide ammo display when a non-weapon (tool/tome) is the active toolbar slot.
    const activeIsWeapon = this.toolbar ? this.toolbar.isActiveWeapon() : true;
    if (!activeIsWeapon) {
      this.ammoEl.textContent = '';
      if (this.ammoReserveEl) this.ammoReserveEl.textContent = '';
      if (this.reloadingEl) this.reloadingEl.style.display = 'none';
      this._updateHeldItemLabel();
      return;
    }

    const current = this.weapons.getCurrentAmmo(this.playerId);
    const reserve = this.weapons.getReserveAmmo(this.playerId);
    const reload  = this.weapons.isReloading(this.playerId);

    this._updateHeldItemLabel();

    if (current === -1) {
      this.ammoEl.textContent = '∞';
      if (this.ammoReserveEl) this.ammoReserveEl.textContent = '';
    } else {
      // Magazin and reserve on separate lines — see `_buildDOM`.
      this.ammoEl.textContent = String(current);
      if (this.ammoReserveEl) {
        this.ammoReserveEl.textContent = reserve === -1
          ? t('hud.reserveInfinite')
          : t('hud.reserve', { count: reserve });
      }
    }

    if (this.reloadingEl) {
      this.reloadingEl.style.display = reload ? 'block' : 'none';
    }

    // Tint the magazine when it is nearly empty. The threshold is a CONSTANT
    // shared with the health bar's own low-state threshold, because "3 rounds
    // left" and "3 HP left" are the same situation and should not look like
    // different severities.
    if (current !== -1 && current <= LOW_AMMO_THRESHOLD) {
      this.ammoEl.style.color = this.theme.healthLow;
    } else {
      this.ammoEl.style.color = this.theme.text;
    }
  }

  // ── Satchel fill bar ───────────────────────────────────────────────────────
  //
  // Shown when a satchel adapter is injected. Displays backpack fill level as
  // a progress bar plus a count, so the player can see at a glance how much
  // room is left without opening the full panel.

  private _updateSatchel(): void {
    if (!this.satchel || !this.satchelBarEl || !this.satchelFillEl || !this.satchelTextEl || !this.satchelLabelEl) return;

    const count = this.satchel.getItemCount();
    const capacity = this.satchel.getCapacity();
    const fraction = capacity > 0 ? Math.min(1, Math.max(0, this.satchel.getFillFraction())) : 0;

    const show = capacity > 0;
    if (show !== this.satchelHudShown) {
      this.satchelHudShown = show;
      this.satchelLabelEl.style.display = show ? '' : 'none';
      this.satchelBarEl.style.display = show ? '' : 'none';
      this.satchelTextEl.style.display = show ? '' : 'none';
    }

    if (!show) return;

    // Write-on-change: `_updateSatchel` runs on the 10 Hz HUD sync, but the
    // fill/text only change when count or capacity does — identical writes
    // still cost a DOM mutation + layout pass each (f17 churn budget).
    const key = `${count}/${capacity}`;
    if (key !== this.satchelHudKey) {
      this.satchelHudKey = key;
      this.satchelFillEl.style.width = `${fraction * 100}%`;
      this.satchelTextEl.textContent = `${count} / ${capacity}`;
    }
  }

  // ── Mana bar ─────────────────────────────────────────────────────────────
  //
  // Shown only when the active toolbar slot holds a skill tome (e.g. Tome of
  // Fireball). Reads Mana / MaxMana from the entity attribute store.

  private _onActiveSlotChanged(slot: ToolbarSlot | null): void {
    if (!slot?.itemId) {
      this.activeTomeTag = null;
      this._updateManaVisibility();
      this._updateHeldItemLabel();
      return;
    }
    const tag = tomeTagForItem(slot.itemId);
    this.activeTomeTag = tag;
    this._updateManaVisibility();
    this._updateHeldItemLabel();
  }

  private _updateHeldItemLabel(): void {
    if (!this.weaponNameEl) return;
    if (this.toolbar) {
      const slot = this.toolbar.getActiveSlot();
      this.weaponNameEl.textContent = this._withTomeLockSuffix(slot, this._resolveHeldItemLabel(slot));
      return;
    }
    if (!this.weapons) {
      this.weaponNameEl.textContent = '';
      return;
    }
    const equippedId = this.weapons.getEquipped(this.playerId);
    const def = equippedId ? this.weapons.getDefinition(equippedId) : null;
    this.weaponNameEl.textContent = def?.name ?? '';
  }

  private _resolveHeldItemLabel(slot: ToolbarSlot | null): string {
    if (!slot?.itemId) return '';
    const s = slot as { label?: string; name?: string };
    if (typeof s.label === 'string' && s.label) return s.label;
    if (typeof s.name === 'string' && s.name) return s.name;
    const catalog = this.toolbar?.getCatalog?.();
    const info = catalog?.get?.(slot.itemId) as { label?: string } | undefined;
    if (info?.label) return info.label;
    const def = this.weapons?.getDefinition?.(slot.itemId) as { name?: string } | undefined;
    if (def?.name) return def.name;
    return slot.itemId;
  }

  /**
   * Append the tome lock reason ("— locked: Requires 16 energy") when the
   * active slot holds a tome whose skill cannot be cast right now. The
   * provider answers null for castable tomes and non-tomes alike, so the
   * suffix appears exactly when the cast gate would refuse.
   */
  private _withTomeLockSuffix(slot: ToolbarSlot | null, label: string): string {
    if (!this.tomeLockProvider || !slot?.itemId || !label) return label;
    if (!tomeTagForItem(slot.itemId)) return label;
    const reason = this.tomeLockProvider(slot.itemId);
    return reason ? `${label} — locked: ${reason}` : label;
  }

  private _updateManaVisibility(): void {
    if (!this.manaEl || !this.manaLabelEl) return;
    this.manaEl.style.display = '';
    this.manaLabelEl.style.display = '';
    this._updateMana();
  }

  private _updateMana(): void {
    if (!this.manaEl) return;
    if (!this.attributes) {
      this.manaEl.textContent = '100 / 100';
      if (this.manaOrbLiquidEl) this.manaOrbLiquidEl.style.height = '100%';
      return;
    }
    const snap = this.attributes.ensure(this.playerId).snapshot();
    const mana = Math.round(snap.Mana ?? 100);
    const maxMana = Math.max(1, Math.round(snap.MaxMana ?? 100));
    this.manaEl.textContent = `${mana} / ${maxMana}`;
    if (this.manaOrbLiquidEl) {
      this.manaOrbLiquidEl.style.height = `${Math.max(0, Math.min(100, (mana / maxMana) * 100))}%`;
    }
  }

  private _updateDebug(): void {
    if (!this.debugEl || !this.showDebug) return;
    // Only the FPS line lives here. `setDebugInfo` owns the additional lines
    // and re-renders the whole box; the two used to fight over `innerHTML`,
    // with this four-times-a-second write discarding whatever the caller had
    // just pushed.
    this.debugEl.textContent = '';
    const fps = this._el('div', { color: this.theme.accent });
    fps.textContent = t('hud.fps', { fps: this.fps });
    this.debugEl.appendChild(fps);
  }

  private _tickDamageFlash(dt: number): void {
    if (!this.damageFlashEl || this.damageFlashTimer <= 0) return;
    this.damageFlashTimer -= dt;
    if (this.damageFlashTimer <= 0) {
      this.damageFlashTimer = 0;
      this.damageFlashEl.style.opacity = '0';
      const el = this.damageFlashEl;
      Engine.timer.setTimeout(() => { el.style.display = 'none'; }, 300);
    } else {
      const fade = Math.min(1, this.damageFlashTimer / 0.35);
      this.damageFlashEl.style.opacity = String(fade * 0.85);
    }
  }

  private _tickNotification(dt: number): void {
    if (!this.notificationEl || this.notificationTimer <= 0) return;
    this.notificationTimer -= dt;
    if (this.notificationTimer <= 0) {
      this.notificationEl.style.opacity = '0';
    }
  }

  // ─── Mode helpers ──────────────────────────────────────────────────────────

  /**
   * Centred XP bar (HUD-003). Reads the LOCAL player's `exp` + `level` from the
   * authoritative `game.players` roster — the same roster the scoreboard reads —
   * and turns the cumulative XP total into "progress within the current level"
   * via the shared progression curve (`xpThresholdForLevel`), never a second copy
   * of the numbers. `current = exp − floor(level)`, `max = floor(level+1) − floor(level)`.
   */
  private _updateXP(): void {
    if (!this.xpFill || !this.xpText) return;
    const raw = this.stateManager?.get?.('game.players');
    // Guard the shape: this fires on EVERY `game.players` change, including the
    // intermediate states before the roster is an array, and a throw here would
    // take down the whole HUD rather than just leaving the bar empty.
    const players: Array<{ id: string; level: number; exp: number }> = Array.isArray(raw) ? raw : [];
    const me = players.find((p) => p.id === this.playerId);
    if (!me || !Number.isFinite(me.level) || !Number.isFinite(me.exp)) {
      this.xpText.textContent = '';
      this.xpFill.style.width = '0%';
      return;
    }
    const level = Math.max(1, Math.min(PROGRESSION_MAX_LEVEL, Math.floor(me.level)));
    const exp = Math.max(0, Math.floor(me.exp));
    const floor = xpThresholdForLevel(level);
    const atCap = level >= PROGRESSION_MAX_LEVEL;
    const ceil = xpThresholdForLevel(Math.min(level + 1, PROGRESSION_MAX_LEVEL));
    const cur = Math.max(0, exp - floor);
    const max = Math.max(1, ceil - floor);
    const frac = atCap ? 1 : Math.min(1, cur / max);
    this.xpFill.style.width = `${frac * 100}%`;
    this.xpText.textContent = atCap
      ? t('hud.levelMax', { level })
      : t('hud.levelXp', { level, cur: Math.round(cur), max: Math.round(max) });
  }

  private _applyMode(): void {
    if (!this.root) return;
    const isPlay  = this.playerMode === 'play';
    const isEdit  = this.playerMode === 'editor';
    const isSpec  = this.playerMode === 'spectator';
    const isShown = this.playerMode !== 'hidden';

    // Core play elements
    const showPlay = (el: HTMLElement | null, show: boolean) => {
      if (el) el.style.display = show ? '' : 'none';
    };

    // The crosshair has a second reason to be hidden besides the player mode:
    // menus and cutscenes hide it through `setCrosshairVisible`.
    //
    // That second reason lives in ITS OWN field rather than being read back off
    // the element. Reading `crosshairEl.style.display` was the obvious way to
    // have one source of truth, and it is a latch: `_applyMode` is the only
    // writer left, so any write of `'none'` — the initial `playerMode` is
    // `'hidden'` whenever a state manager is present, so `_buildDOM` writes it on
    // every boot — was read back as "an external caller hid this" and re-hidden
    // forever. Every later switch into play mode then preserved the hide. The
    // crosshair never came back, in any mode, with no visible cause.
    //
    // One writer per decision, as intended: the mode writes the mode half, the
    // external API writes the external half, and `_applyMode` is the only place
    // the two are combined.
    showPlay(this.crosshairEl, isPlay && !this.crosshairSuppressedExternally);

    showPlay(this.healthAreaEl,     isPlay);
    showPlay(this.rpgDockEl,     isPlay);
    showPlay(this.ammoAreaEl,       isPlay);
    showPlay(this.playLayerEl,      isPlay);
    showPlay(this.editorBadgeEl,    isEdit);
    showPlay(this.spectatorBannerEl, isSpec);
    showPlay(this.teamBarEl,        isPlay);
    showPlay(this.playerListEl,     isPlay || isSpec);
    showPlay(this.damageFlashEl,    isPlay || isSpec);
    showPlay(this.atmosphereEl,     isPlay || isSpec);
    showPlay(this.xpBar,            isPlay);

    // The archetype badge is the one element whose visibility depends on BOTH
    // the mode and whether an archetype was ever set, so `_applyMode` owns it
    // rather than `_updateArchetypeBadge`. Two owners of one `display` meant a
    // theme change arriving after a mode switch could resurrect a badge the
    // mode had just hidden.
    showPlay(this.archetypeBadgeEl, isPlay && this.archetypeName.length > 0);

    if (isEdit) this._updateEditorBadge();
    if (isSpec) this._updateSpectatorBanner();
    if (isPlay) { this._updatePlayLayer(); this._updateTeamBar(); this._updateXP(); }

    if (this.root) this.root.style.display = (isShown && this.visible) ? 'block' : 'none';
  }

  private _updatePlayLayer(): void {
    if (!this.playLayerEl) return;
    const timerEl = this.timerEl;
    const roundInfoEl = this.roundInfoEl;
    const enemyInfoEl = this.enemyInfoEl;

    if (timerEl) {
      const secs  = Math.max(0, Math.ceil(this.roundTimeRemaining));
      const mm    = String(Math.floor(secs / 60)).padStart(2, '0');
      const ss    = String(secs % 60).padStart(2, '0');
      timerEl.textContent = this.roundTimeRemaining > 0 ? `${mm}:${ss}` : '';
    }
    if (roundInfoEl) {
      if (this.isHordeModeActive) {
        roundInfoEl.textContent = this.roundNumber > 0
          ? t('hud.wave', { wave: this.roundNumber })
          : t('hud.horde');
      } else if (this.roundNumber > 0) {
        roundInfoEl.textContent = t('hud.round', { round: this.roundNumber });
      } else {
        roundInfoEl.textContent = '';
      }
    }
    if (enemyInfoEl) {
      if (this.enemiesRemaining !== null) {
        enemyInfoEl.textContent = this.kills > 0
          ? t('hud.killsLeft', { kills: this.kills, left: this.enemiesRemaining })
          : t('hud.enemiesRemaining', { count: this.enemiesRemaining });
      } else if (this.waveStatusText) {
        // A different sentence from the branch above: that one counts what is
        // LEFT, this one names the wave's state. One key for both would put
        // the English "LEFT" after "Wave active".
        enemyInfoEl.textContent = this.kills > 0
          ? t('hud.killsStatus', { kills: this.kills, status: this.waveStatusText })
          : this.waveStatusText;
      } else if (this.killLimit > 0) {
        enemyInfoEl.textContent = t('hud.killsLimit', { kills: this.kills, limit: this.killLimit });
      } else {
        enemyInfoEl.textContent = '';
      }
    }
  }

  private _onHordeWaveState(payload: any): void {
    if (!payload || typeof payload !== 'object') return;
    // Mark HUD as in horde mode and suppress the FFA kill-limit counter.
    this.isHordeModeActive = true;
    this.killLimit = 0;
    if (typeof payload.wave === 'number') {
      this.roundNumber = payload.wave;
    }
    if (typeof payload.kills === 'number') {
      this.kills = payload.kills;
    }
    if (typeof payload.enemyCount === 'number') {
      this.enemiesRemaining = payload.enemyCount;
    }
    if (typeof payload.status === 'string') {
      switch (payload.status) {
        case 'waiting_to_start':
          this.waveStatusText = t('hud.horde.start');
          break;
        case 'waiting':
          this.waveStatusText = t('hud.horde.preparing');
          break;
        case 'active':
          this.waveStatusText = t('hud.horde.active');
          break;
        case 'stopped':
          this.waveStatusText = t('hud.horde.ended');
          this.isHordeModeActive = false;
          break;
        case 'victory':
          this.waveStatusText = t('hud.horde.victory');
          break;
        case 'initiated':
          this.waveStatusText = t('hud.horde.launched');
          break;
        default:
          // The raw status, on purpose. An unknown status is still VISIBLE:
          // the machine value reaches the player instead of being replaced by
          // a generic sentence that would hide the fact that the server sent
          // something this build does not know.
          this.waveStatusText = payload.status;
      }
    }
    if (typeof payload.nextWaveIn === 'number') {
      this.waveStatusText = t('hud.horde.nextWave', { seconds: Math.ceil(payload.nextWaveIn) });
    }
    // When a wave is actively in progress and enemies are known, clear the
    // generic wave status text so the enemy count line takes priority.
    if (payload.status === 'active' && typeof payload.enemyCount === 'number') {
      this.waveStatusText = '';
    }
    this._updatePlayLayer();
  }

  private _updateEditorBadge(): void {
    // Prefers the direct element reference and falls back to the id lookup,
    // because the id is part of what this HUD exposes to debug tooling.
    const countEl = this.editorEntityCountEl ?? document.getElementById('_hud_entcount');
    if (countEl) countEl.textContent = t('hud.entities', { count: this.entityCount });
  }

  private _updateSpectatorBanner(): void {
    if (!this.spectatorBannerEl) return;
    // No emoji. An eye glyph next to a monospace label renders in a
    // full-colour system font at whatever size the fallback picks, which is
    // the one pixel of the HUD that does not match the rest of the interface.
    //
    // The name is assigned as TEXT, never interpolated into markup: it arrives
    // from the network, and `innerHTML` would turn a player called
    // `<img onerror=…>` into script execution on every spectator's screen.
    this.spectatorBannerEl.textContent = '';

    const heading = this._el('div', { letterSpacing: '2px' });
    heading.textContent = this.spectatingName
      ? t('hud.spectating', { name: this.spectatingName })
      : t('hud.spectatorMode');
    this.spectatorBannerEl.appendChild(heading);

    const sub = this._el('div', {
      fontSize: '10px', color: this.theme.text, letterSpacing: '1px',
    });
    sub.textContent = t('hud.freeCamera');
    this.spectatorBannerEl.appendChild(sub);
  }

  private _updateTeamBar(): void {
    if (!this.teamBarEl) return;
    const colors: Record<string, string> = {
      red:  '#cc3322',
      blue: '#2266cc',
      none: this.theme.accent,
    };
    this.teamBarEl.style.background = colors[this.team] ?? 'transparent';
  }

  private _updateArchetypeBadge(): void {
    if (!this.archetypeBadgeEl) return;
    // Content only — visibility is `_applyMode`'s job (see the note there).
    if (!this.archetypeName) {
      this.archetypeBadgeEl.textContent = '';
      return;
    }

    // Built from nodes rather than an interpolated string, so the archetype
    // title can never be read as markup.
    this.archetypeBadgeEl.textContent = '';

    const name = this._el('div', {});
    name.textContent = this.archetypeName.toUpperCase();
    this.archetypeBadgeEl.appendChild(name);

    if (this.archetypeTitle) {
      const title = this._el('div', {
        fontSize: '9px', color: this.theme.text, letterSpacing: '1px',
      });
      title.textContent = this.archetypeTitle.toUpperCase();
      this.archetypeBadgeEl.appendChild(title);
    }
  }

  /**
   * Re-label the HUD in the active language.
   *
   * Called when the language changes, and from nothing else — the DOM is
   * BUILT in the active language, so a HUD that was built in English and
   * never re-labelled is a HUD that says "Health" to an Arabic player.
   *
   * Everything with a WORD in it is re-derived. The numbers are not: a
   * magazine count is a number in every language.
   */
  private _applyLocaleStrings(): void {
    if (this.healthLabelEl) this.healthLabelEl.textContent = t('hud.health');
    if (this.reloadingEl) this.reloadingEl.textContent = t('hud.reloading');
    if (this.manaLabelEl) this.manaLabelEl.textContent = t('hud.mana');
    if (this.satchelLabelEl) this.satchelLabelEl.textContent = t('hud.satchel');
    if (this.editorBadgeHeadingEl) this.editorBadgeHeadingEl.textContent = t('hud.editorMode');

    // The corners mirror with the language, so the anchors are re-applied —
    // a panel that stayed on the left while the text ran from the right
    // would read as a layout bug even though every string was correct.
    for (const apply of this.anchorAppliers) apply();

    // The dynamic lines are re-derived rather than re-read: they are built
    // from live state, and the state has not changed — only the language
    // has.
    this._updateEditorBadge();
    this._updateSpectatorBanner();
    this._updatePlayLayer();
    this._updateXP();
    this._updateDebug();
    this._updateAmmo();
    for (const [panelId, panel] of this.runtimePanelDefinitions.entries()) {
      this._renderRuntimePanel(panelId, panel);
    }
  }

  private _applyTheme(): void {
    const theme = this.theme;

    if (this.atmosphereEl) {
      this.atmosphereEl.style.background = theme.atmosphere;
    }
    if (this.damageFlashEl) {
      this.damageFlashEl.style.background = `radial-gradient(ellipse at center, transparent 40%, ${theme.damageFlash} 100%)`;
    }
    if (this.crosshairEl) {
      // The crosshair is four ticks plus a dot (see `_buildDOM`), so the theme
      // has to reach the children — restyling the container's own border, as it
      // did when the crosshair was a single element, changes nothing visible.
      for (const part of Array.from(this.crosshairEl.children)) {
        (part as HTMLElement).style.background = theme.crosshair;
        (part as HTMLElement).style.boxShadow = `0 0 3px ${theme.shadow}`;
      }
    }

    [
      this.healthAreaEl,
      this.ammoAreaEl,
      this.debugEl,
      this.playerListEl,
      this.editorBadgeEl,
      this.spectatorBannerEl,
    ].forEach((panel) => {
      if (!panel) return;
      panel.style.background = theme.panel;
      panel.style.border = `1px solid ${theme.border}`;
      panel.style.boxShadow = PANEL_BOX_SHADOW;
    });

    if (this.healthBar) {
      this.healthBar.style.background = theme.background;
      this.healthBar.style.border = `1px solid ${theme.border}`;
    }
    if (this.shieldBar) {
      this.shieldBar.style.background = theme.background;
      this.shieldBar.style.border = `1px solid ${theme.border}`;
    }
    if (this.weaponNameEl) {
      this.weaponNameEl.style.color = theme.accent;
    }
    if (this.manaLabelEl) {
      this.manaLabelEl.style.color = theme.accent;
    }
    if (this.manaEl) {
      this.manaEl.style.color = '#c084ff';
    }
    if (this.notificationEl) {
      this.notificationEl.style.color = theme.notification;
      this.notificationEl.style.textShadow = `0 0 12px ${theme.shadow}, 0 1px 2px #000`;
    }
    if (this.timerEl) {
      this.timerEl.style.color = theme.text;
      this.timerEl.style.textShadow = `0 0 8px ${theme.shadow}`;
    }
    if (this.roundInfoEl) {
      this.roundInfoEl.style.color = theme.accent;
      this.roundInfoEl.style.textShadow = `0 0 6px ${theme.shadow}`;
    }
    if (this.enemyInfoEl) {
      this.enemyInfoEl.style.color = theme.text;
      this.enemyInfoEl.style.textShadow = `0 0 6px ${theme.shadow}`;
    }
    if (this.editorBadgeEl) {
      this.editorBadgeEl.style.color = theme.accent;
    }

    this._updateArchetypeBadge();
    this._updateHealth();
    this._updateAmmo();
    this._updateTeamBar();

    for (const [panelId, panelDef] of this.runtimePanelDefinitions.entries()) {
      this._renderRuntimePanel(panelId, panelDef);
    }
  }

  private _resetStateSubscriptions(): void {
    this.unsubs.forEach((unsub) => unsub());
    this.unsubs = [];
    if (this.mounted) {
      this._attachStateSubscriptions();
    }
  }

  private _attachStateSubscriptions(): void {
    // Re-register gameBus subscriptions (these must survive setPlayerId resets).
    this.subscribePickupFeedback();
    this.unsubs.push(gameBus.on('hordeWaveState', this._onHordeWaveState.bind(this)));
    this.unsubs.push(gameBus.on('gameModeStarted', (payload) => {
      const wasHorde = this.isHordeModeActive;
      this.isHordeModeActive = payload.modeName === 'horde';
      if (wasHorde !== this.isHordeModeActive) {
        if (!this.isHordeModeActive) {
          // Leaving horde — reset horde-only state.
          this.enemiesRemaining = null;
          this.waveStatusText = '';
          this.kills = 0;
          this.roundNumber = 0;
        }
        this._updatePlayLayer();
      }
    }));

    if (!this.stateManager) return;
    const refreshHealth = () => this._updateHealth();
    this.unsubs.push(this.stateManager.subscribe(`health.${this.playerId}.hp`, refreshHealth));
    this.unsubs.push(this.stateManager.subscribe(`health.${this.playerId}.maxHp`, refreshHealth));
    this.unsubs.push(this.stateManager.subscribe(`health.${this.playerId}.shield`, refreshHealth));
    this.unsubs.push(this.stateManager.subscribe(`health.${this.playerId}.maxShield`, refreshHealth));
    this.unsubs.push(this.stateManager.subscribe('ui.hud.mode', (value) => {
      this._applyPlayerModeState(this._normalizePlayerMode(value));
    }));
    this.unsubs.push(this.stateManager.subscribe('hud.visible', (value) => {
      this._applyVisibilityState(Boolean(value));
    }));
    // HUD-003: the XP bar reads the local player off the authoritative
    // `game.players` roster, so it refreshes when that roster changes (level up,
    // XP award, the roster first arriving).
    this.unsubs.push(this.stateManager.subscribe('game.players', () => this._updateXP()));
    this._updateXP();

    const currentMode = this._readStateValue('ui.hud.mode');
    if (currentMode !== undefined) {
      this._applyPlayerModeState(this._normalizePlayerMode(currentMode));
    }
    const currentVisible = this._readStateValue('hud.visible');
    if (typeof currentVisible === 'boolean') {
      this._applyVisibilityState(currentVisible);
    }
  }

  private _applyPlayerModeState(mode: PlayerHUDMode): void {
    if (this.playerMode === mode) return;
    this.playerMode = mode;
    this._applyMode();
    gameBus.emit('stateMutation', {
      source: 'hudSystem',
      path: 'ui.hud.mode',
      changedCount: 1,
    });
  }

  private _applyVisibilityState(visible: boolean): void {
    this.visible = visible;
    if (this.root) {
      this.root.style.display = (visible && this.playerMode !== 'hidden') ? 'block' : 'none';
    }
    gameBus.emit('stateMutation', {
      source: 'hudSystem',
      path: 'hud.visible',
      changedCount: 1,
    });
  }

  private _normalizePlayerMode(value: unknown): PlayerHUDMode {
    switch (value) {
      case 'play':
      case 'editor':
      case 'spectator':
      case 'hidden':
        return value;
      default:
        return 'hidden';
    }
  }

  private _readNumber(path: string): number | null {
    const value = this._readStateValue(path);
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  private _readStateValue(path: string): unknown {
    if (!this.stateManager) return undefined;
    if (typeof this.stateManager.getRaw === 'function') {
      return this.stateManager.getRaw(path);
    }
    if (typeof this.stateManager.get === 'function') {
      return this.stateManager.get(path);
    }
    return undefined;
  }

  // ─── DOM helper ───────────────────────────────────────────────────────────

  private _el(tag: string, styles: Partial<CSSStyleDeclaration>): HTMLDivElement {
    const el = document.createElement(tag) as HTMLDivElement;
    // Every px value passes through the scale here — one choke point, so no
    // panel can quietly opt out of auto-scaling by being built later. The
    // whitelist keeps coordinates (`transform`, gradients) at design size; see
    // `HUD_SCALABLE_PROPS`.
    const target = el.style as unknown as Record<string, unknown>;
    for (const [prop, value] of Object.entries(styles)) {
      if (value === undefined || value === null) continue;
      target[prop] = HUD_SCALABLE_PROPS.has(prop) ? scaleCssText(value as string | number, this.hudScale) : value;
    }
    return el;
  }

  private _renderRuntimePanel(panelId: string, panel: HUDRuntimePanelDefinition): void {
    if (!this.runtimePanelHostEl) {
      return;
    }

    const existing = this.runtimePanelElements.get(panelId);
    if (existing) {
      existing.remove();
      this.runtimePanelElements.delete(panelId);
    }

    const wrapper = this._el('div', {
      background: this.theme.panel,
      border: `1px solid ${this.theme.border}`,
      borderRadius: OGUI_RADIUS.none,
      boxShadow: PANEL_BOX_SHADOW,
      padding: `${OGUI_SPACE.sm} ${OGUI_SPACE.md}`,
      color: this.theme.text,
      fontFamily: OGUI.font,
      fontSize: '10px',
      letterSpacing: '0.6px',
    });
    wrapper.dataset['runtimePanelId'] = panelId;

    const title = this._el('div', {
      fontSize: '10px',
      fontWeight: 'bold',
      color: this.theme.accent,
      letterSpacing: '2px',
      marginBottom: OGUI_SPACE.xs,
      textTransform: 'uppercase',
    });
    title.textContent = panel.title;
    wrapper.appendChild(title);

    if (panel.subtitle) {
      const subtitle = this._el('div', {
        color: this.theme.text,
        opacity: '0.75',
        marginBottom: OGUI_SPACE.sm,
        lineHeight: '1.4',
      });
      subtitle.textContent = panel.subtitle;
      wrapper.appendChild(subtitle);
    }

    for (const control of panel.controls) {
      wrapper.appendChild(this._buildRuntimeControl(panelId, control));
    }

    this.runtimePanelHostEl.appendChild(wrapper);
    this.runtimePanelElements.set(panelId, wrapper);
  }

  private _buildRuntimeControl(panelId: string, control: HUDRuntimeControlDefinition): HTMLDivElement {
    const row = this._el('div', {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: OGUI_SPACE.sm,
      marginBottom: OGUI_SPACE.xs,
    });

    const label = this._el('div', {
      flex: '1 1 auto',
      color: this.theme.text,
      opacity: control.disabled ? '0.55' : '1',
    });
    label.textContent = control.label;
    row.appendChild(label);

    // The base control style used to be re-typed for all four kinds, which is
    // why a text input, a number field and a RUN button had three different
    // paddings. One helper, one look.
    const styleControl = <T extends HTMLElement>(el: T, width?: string): T => {
      Object.assign(el.style, {
        background: OGUI.bgSunken,
        border: `1px solid ${this.theme.border}`,
        borderRadius: OGUI_RADIUS.sm,
        color: this.theme.text,
        fontFamily: OGUI.font,
        fontSize: '10px',
        opacity: control.disabled === true ? '0.6' : '1',
        ...(width ? { width } : {}),
      });
      return el;
    };

    switch (control.kind) {
      case 'toggle': {
        const button = document.createElement('button');
        button.type = 'button';
        button.disabled = control.disabled === true;
        const on = control.value === true;
        button.textContent = on ? t('common.on') : t('common.off');
        button.setAttribute('aria-pressed', on ? 'true' : 'false');
        styleControl(button, '54px');
        // ON/OFF as colour, not as a text change: the word stays legible in
        // both states, so the state is carried by hue the way every other
        // indicator in the UI carries it.
        Object.assign(button.style, {
          color: on ? OGUI.toggleOn : OGUI.warn,
          borderColor: on ? OGUI.toggleOn : this.theme.border,
          letterSpacing: '1px',
          transition: `background ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}, color ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}`,
        });
        button.addEventListener('click', () => {
          this._emitRuntimePanelEvent(panelId, control, !on);
        });
        row.appendChild(button as unknown as HTMLDivElement);
        break;
      }
      case 'number': {
        const input = document.createElement('input');
        input.type = 'number';
        input.disabled = control.disabled === true;
        if (typeof control.min === 'number') input.min = String(control.min);
        if (typeof control.max === 'number') input.max = String(control.max);
        if (typeof control.step === 'number') input.step = String(control.step);
        if (typeof control.value === 'number') input.value = String(control.value);
        styleControl(input, '84px');
        Object.assign(input.style, { padding: `${OGUI_SPACE.xxs} ${OGUI_SPACE.xs}` });
        input.addEventListener('change', () => {
          const parsed = Number(input.value);
          if (Number.isFinite(parsed)) {
            this._emitRuntimePanelEvent(panelId, control, parsed);
          }
        });
        row.appendChild(input as unknown as HTMLDivElement);
        break;
      }
      case 'text': {
        const input = document.createElement('input');
        input.type = 'text';
        input.disabled = control.disabled === true;
        input.value = typeof control.value === 'string' ? control.value : '';
        styleControl(input, '120px');
        Object.assign(input.style, { padding: `${OGUI_SPACE.xxs} ${OGUI_SPACE.xs}` });
        input.addEventListener('change', () => {
          this._emitRuntimePanelEvent(panelId, control, input.value);
        });
        row.appendChild(input as unknown as HTMLDivElement);
        break;
      }
      case 'action':
      default: {
        const button = document.createElement('button');
        button.type = 'button';
        button.disabled = control.disabled === true;
        button.textContent = t('common.run');
        styleControl(button, '54px');
        Object.assign(button.style, { letterSpacing: '1px' });
        button.addEventListener('click', () => {
          this._emitRuntimePanelEvent(panelId, control, true);
        });
        row.appendChild(button as unknown as HTMLDivElement);
        break;
      }
    }

    return row;
  }

  private _emitRuntimePanelEvent(panelId: string, control: HUDRuntimeControlDefinition, value: unknown): void {
    (gameBus as any).emit(control.emitEvent, {
      panelId,
      controlId: control.id,
      value,
      ...(control.payload ?? {}),
    });
  }
}

// ─── Re-exports ─────────────────────────────────────────────────────────────
// Public types and constants previously exported from HUDSystem.ts are
// re-exported here so existing consumers are unaffected by the split.

export type {
  PlayerHUDMode,
  HUDRuntimeControlKind,
  HUDRuntimeControlDefinition,
  HUDRuntimePanelDefinition,
  HUDConfig,
} from './HUDSystemTypes';

export {
  HUD_REFERENCE_MIN_DIM,
  HUD_SCALE_MIN,
  HUD_SCALE_MAX,
  HUD_SCALABLE_PROPS,
  XP_BAR_FILL,
  DEFAULT_THEME,
  PANEL_BOX_SHADOW,
} from './HUDSystemConstants';

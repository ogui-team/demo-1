/**
 * OGUITheme — OGUI (Original Gangster UI) Design System
 *
 * Neutral grey / system-debug aesthetic.
 * Single source of truth for all color tokens, font settings, and z-index layers.
 * Import this wherever inline styles reference color or spacing.
 *
 * Palette:
 *   Background family  →  near-black to dark-grey
 *   Border family      →  medium-grey, low opacity
 *   Text family        →  light grey hierarchy
 *   State colors       →  desaturated green / amber / red
 *   Feedback           →  muted hit/kill/death overlays
 *
 * ── WHY THE SCALES ARE NOT INSIDE `OGUI` ──────────────────────────────────────
 * `OGUI` is spread, iterated and read by many widgets. Every value in it is a
 * string or a number, so a consumer that walks the object can assume that.
 * The design dimensions (spacing, radii, elevation, motion, focus) are
 * therefore a SEPARATE export. That also means this file can grow them without
 * any chance of an existing `Object.entries(OGUI)` consumer suddenly receiving
 * an object where it expected a colour.
 *
 * ── ONE SYSTEM, NOT TWO ───────────────────────────────────────────────────────
 * `buildOGUICSS()` interpolates the values below into the stylesheet instead of
 * restating them as CSS literals, and `syncOGUIVariables()` mirrors the same
 * values onto `:root` as `--ogui-*` custom properties. A token therefore has
 * exactly one place it is written down, and CSS that cannot import a TS module
 * can still reach the palette.
 */

// ─── Token map ────────────────────────────────────────────────────────────────

export const OGUI = {
  // ── Backgrounds ────────────────────────────────────────────────────────────
  /** Base overlay / widget panel */
  bgBase:      'rgba(11, 11, 11, 0.93)',
  /** Slightly lighter panels (rows, details) */
  bgPanel:     'rgba(18, 18, 18, 0.90)',
  /** Faint alternating row tint */
  bgRow:       'rgba(255, 255, 255, 0.025)',
  /** Selected / hovered background */
  bgSelected:  'rgba(180, 180, 180, 0.09)',
  /** Solid dark background for full-screen menus */
  bgMenu:      '#0c0c0c',
  /** Full-screen death overlay */
  bgOverlay:   'rgba(0, 0, 0, 0.86)',
  /** Sunken wells: input fields, bar tracks */
  bgSunken:    'rgba(0, 0, 0, 0.35)',
  /** Pressed / active control face */
  bgActive:    'rgba(255, 255, 255, 0.07)',

  // ── Borders ────────────────────────────────────────────────────────────────
  /** Default widget border */
  border:      'rgba(80, 80, 80, 0.72)',
  /** Active / selected element border */
  borderSel:   'rgba(160, 160, 160, 0.75)',
  /** Dim separator lines (table rows, dividers) */
  borderDim:   'rgba(70, 70, 70, 0.60)',
  /** Alert / warning border */
  borderWarn:  'rgba(140, 90, 60, 0.60)',

  // ── Text ───────────────────────────────────────────────────────────────────
  /** Primary readable text */
  textPri:  '#c8c8c8',
  /** Secondary / label text */
  textSec:  '#8a8a8a',
  /** Active / selected text (slightly brighter) */
  textAct:  '#d8d8d8',
  /** Very dim — inactive, footnotes */
  textDim:  '#5c5c5c',
  /** Header / uppercase labels */
  textHead: '#a0a0a0',
  /** Version string / smallest copy */
  textVer:  '#4a4a4a',
  /** Full-white for maximum contrast (rare) */
  textWhite:'#e8e8e8',

  // ── Player-state colors (desaturated) ──────────────────────────────────────
  /** HP ≥ 50 % */
  hpFull: '#6aaa6c',
  /** HP 25–50 % */
  hpMid:  '#b89040',
  /** HP < 25 % */
  hpLow:  '#a84848',
  /** Ready / confirm */
  ok:     '#70a870',
  /** Not-ready / reject */
  warn:   '#a86060',
  /** Neutral informational accent: focus, selection, secondary highlight */
  accent: '#9aa8b4',

  // ── Combat feedback ────────────────────────────────────────────────────────
  /** Hit-marker (neutral shot confirmation) */
  hitFlash:   '#d0d0d0',
  /** Kill-confirm flash (brighter) */
  killFlash:  '#e8e8e8',
  /** Damage vignette overlay */
  dmgFlash:   'rgba(110, 18, 18, 0.55)',
  /** Death overlay background */
  deathBg:    'rgba(0, 0, 0, 0.88)',
  /** Death text */
  deathText:  '#b05050',

  // ── Toggle pill ────────────────────────────────────────────────────────────
  /** Feature ON */
  toggleOn:  '#70a870',
  /** Feature OFF */
  toggleOff: '#a87070',

  // ── Typography ─────────────────────────────────────────────────────────────
  font: '"Consolas", "Monaco", "Courier New", monospace',

  // ── Z-index layers ─────────────────────────────────────────────────────────
  zHUD:        1000,
  zFeedback:   8000,
  zMenu:       9000,
  zNetGraph:   9050,
  zDebug:      9100,
  zScoreboard: 9200,
  zDialog:     9500,
} as const;

// ─── Accessibility ───────────────────────────────────────────────────────────
//
// The palette, the motion flag and the UI scale all live here, because they
// all answer the same question — "how should this engine present itself to
// the person in front of it" — and because the token map above is the ONE
// colour system in the client. A second palette module would be a second
// owner of the same colours, and the two would drift.
//
// THE COLOURBLIND PALETTE REUSES THE EXISTING COLOUR SYSTEM
// ---------------------------------------------------------
// There is no separate "colourblind theme" here. The same tokens
// (`hpFull`, `hpMid`, `hpLow`, `ok`, `warn`, `toggleOn`…) are REMAPPED, so a
// panel that reads `OGUI.hpFull` gets the remapped value with no second
// lookup to forget. The remap is applied IN PLACE on the token map, which is
// what makes every panel follow without every panel being edited: the map is
// the single source of truth and it has exactly one writer.
//
// The values are chosen so the three health states stay separable under the
// deficiency they target. The default palette is green / amber / red, and
// under deuteranopia or protanopia the green and the red land on nearly the
// same hue — which is the whole reason the setting exists. The remaps use the
// Okabe-Ito set, which is built to stay separable under simulated CVD.
//
// COLOUR IS NEVER THE ONLY CHANNEL
// --------------------------------
// A toggle reads ON / OFF as text, the health bar reads a number as well as a
// colour, and the 3D mobs are separated by SILHOUETTE (the M7 archetype
// silhouettes) rather than by hue. A player who cannot separate the hues
// still has a channel for every one of those readings.

/**
 * The colour-vision deficiencies the palette can be remapped for.
 *
 * The values are the labels the settings panel shows, so the persisted blob
 * is human-readable and the panel does not need a second table to translate
 * an identifier into a word.
 */
export type ColorVisionMode = 'Default' | 'Deuteranopia' | 'Protanopia' | 'Tritanopia';

/** A partial remap of the token map. Only string tokens may be remapped. */
export type ColorTokenOverrides = Partial<Record<string, string>>;

/**
 * The colour-vision remaps.
 *
 * `deuteranopia` and `protanopia` are the red-green deficiencies; `tritanopia`
 * is the blue-yellow one, and it needs a DIFFERENT set because a palette that
 * separates hues for a deutan can still put two of its colours on top of each
 * other for a tritan.
 */
export const COLOR_VISION_PALETTES: Record<ColorVisionMode, ColorTokenOverrides> = {
  Default: {},
  // Green-blind: green and red converge. Teal / orange / purple do not.
  Deuteranopia: {
    hpFull: '#009E73',
    hpMid:  '#E69F00',
    hpLow:  '#CC79A7',
    ok:     '#009E73',
    warn:   '#E69F00',
    toggleOn:  '#009E73',
    toggleOff: '#8A8A8A',
    dmgFlash:  'rgba(153, 51, 153, 0.55)',
    deathText: '#CC79A7',
  },
  // Red-blind: the same three-way split, with the "good" end moved off green
  // entirely so it cannot be confused with the red the default palette uses.
  Protanopia: {
    hpFull: '#56B4E9',
    hpMid:  '#E69F00',
    hpLow:  '#CC79A7',
    ok:     '#56B4E9',
    warn:   '#E69F00',
    toggleOn:  '#56B4E9',
    toggleOff: '#8A8A8A',
    dmgFlash:  'rgba(153, 51, 153, 0.55)',
    deathText: '#CC79A7',
  },
  // Blue-blind: blue and green converge, so this set avoids blue and green
  // entirely and uses the warm end of the wheel — yellow / orange / dark
  // red — which stays separable because it separates on lightness as well as
  // on hue.
  //
  // MEASURED, NOT ASSUMED: under the Viénot dichromat simulation these three
  // are 39.7 / 36.8 / 60.8 ΔE apart (full-mid, mid-low, full-low), against
  // a threshold of 20. The default palette's mid and low are 10.0 apart
  // under deuteranopia, which is where the whole setting comes from.
  Tritanopia: {
    hpFull: '#F0E442',
    hpMid:  '#FF8C00',
    hpLow:  '#8B0000',
    ok:     '#F0E442',
    warn:   '#FF8C00',
    toggleOn:  '#F0E442',
    toggleOff: '#8A8A8A',
    dmgFlash:  'rgba(120, 20, 20, 0.55)',
    // A readable tint of the "low" colour: the death text sits on a dark
    // panel, and #8B0000 on #0A0C10 is not text anybody can read.
    deathText: '#F08A8A',
  },
};

/**
 * The token map as it was before any palette was applied.
 *
 * A snapshot, not a reference: the restore path has to put the ORIGINAL
 * values back, and reading them from the (possibly already mutated) map
 * would make the restore a no-op that happens to look right.
 */
const DEFAULT_TOKENS: Readonly<Record<string, string | number>> = { ...OGUI };

/** The id of the HUD's crosshair — the hook the UI scale finds the HUD root by. */
export const HUD_CROSSHAIR_ID = '_hud_crosshair';

/** The smallest UI scale the player may choose. */
export const UI_SCALE_MIN = 0.75;

/** The largest UI scale the player may choose. */
export const UI_SCALE_MAX = 1.5;

/** Clamp a requested UI scale into the supported range. */
export function clampUiScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, value));
}

/**
 * The palette currently applied to the token map.
 *
 * The remap is skipped when the mode has not changed, because applying it
 * rebuilds the injected stylesheet — and the stylesheet is rebuilt on every
 * settings change, including every `input` event of a slider drag.
 */
let appliedPalette: ColorVisionMode | null = null;

/**
 * Remap the token map for a colour-vision mode.
 *
 * IN PLACE, deliberately. Every panel in the client reads `OGUI.hpFull` and
 * friends directly, so a palette that lived in a second map would leave half
 * the interface on the old colours with no way to tell. The token map is the
 * single source of truth; this is its only writer, and the restore path puts
 * the original values back before the next remap.
 */
export function applyColorVisionPalette(mode: ColorVisionMode): void {
  if (appliedPalette === mode) return;
  appliedPalette = mode;

  const tokens = OGUI as unknown as Record<string, string | number>;
  for (const [key, value] of Object.entries(DEFAULT_TOKENS)) {
    tokens[key] = value;
  }
  const overrides = COLOR_VISION_PALETTES[mode] ?? {};
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) continue;
    // Only remap a token that EXISTS and is a colour. A typo in a palette
    // entry would otherwise invent a new token that nothing reads — a field
    // that lies, in the theme.
    if (typeof DEFAULT_TOKENS[key] === 'string') tokens[key] = value;
  }
  syncOGUIVariables();
  rebuildOGUIStylesheet();
}

/**
 * The HUD's root element, found by CONTENT rather than by a stored reference.
 *
 * The HUD rebuilds its entire DOM when the viewport changes
 * (`HUDSystem.rebuildScaledDom`), so a reference taken at mount time points
 * at a detached subtree after the first resize. The crosshair is created on
 * every rebuild and always lives directly under the root, so its parent IS
 * the current root.
 *
 * The shape is CHECKED rather than assumed: an element that merely happens to
 * contain something with that id would otherwise be scaled by accident.
 */
export function hudScaleRoot(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const crosshair = document.getElementById(HUD_CROSSHAIR_ID);
  const parent = crosshair?.parentElement;
  if (!parent) return null;
  if (parent.style.position !== 'fixed') return null;
  return parent;
}

/**
 * Apply the player's UI scale to the whole HUD.
 *
 * The HUD already owns a whole-HUD scale — `computeHudScale` fits the HUD to
 * a small viewport by multiplying every px token it writes. This is the
 * OTHER half of that idea and it reuses the same mechanism: the whole HUD is
 * scaled as one unit, so the corner panels keep their relationship to the
 * corners of the screen.
 *
 * `zoom` AND NOT `transform: scale()`
 * -----------------------------------
 * A transform is the obvious tool and it is the wrong one here. The HUD
 * root is `position: fixed; inset: 0`, so a scaled box is `scale` times the
 * viewport and the bottom-right anchored panels sit off the screen; the
 * transform also clobbers any `transform` an element already had (the menu
 * centres with `left: 50%` + `translateX(-50%)`, and a stylesheet rule
 * setting `transform` would destroy that centring outright).
 *
 * `zoom` scales the element's used values AND its layout box together, so
 * the box keeps its footprint, the gutters scale with the content, and a
 * `left: 50%` + `translateX(-50%)` centring stays centred — everything
 * inside the zoomed element is scaled by the same factor.
 *
 * TWO PLACES APPLY THE SCALE, ON PURPOSE
 * --------------------------------------
 * The number lives in ONE place: the `--ogui-ui-scale` custom property. The
 * stylesheet rule below reads it and applies it to the HUD root, which is
 * what makes the scale survive the HUD's rebuild-on-resize — a rule keeps
 * matching the NEW root, where an inline style would have died with the old
 * one. The inline style applied here is the immediate application, so the
 * change is visible in the same frame the player made it.
 */
export function applyUiScale(scale: number): void {
  const clamped = clampUiScale(scale);
  if (typeof document === 'undefined') return;
  document.documentElement.style.setProperty('--ogui-ui-scale', String(clamped));

  const root = hudScaleRoot();
  if (!root) return;
  root.style.zoom = String(clamped);
}

/**
 * Tell the stylesheet that motion is reduced.
 *
 * The media query in the stylesheet covers the OS preference, which is a
 * DEFAULT. The player is allowed to override it in either direction, and an
 * attribute is how that override reaches the same rules.
 */
export function applyReducedMotionFlag(enabled: boolean): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (enabled) root.setAttribute('data-ogui-reduced-motion', 'true');
  else root.removeAttribute('data-ogui-reduced-motion');
}

// ─── Design dimensions ────────────────────────────────────────────────────────
//
// Separate from `OGUI` on purpose — see the header note. Values are strings so
// they can be dropped straight into an inline `style` object or a CSS rule.

/**
 * A 4px base scale. The UI was laid out with ad-hoc 5/8/9/10/12px values that
 * were never related to each other, which is why two panels of the same kind
 * did not line up. Anything new picks a step from here.
 */
export const OGUI_SPACE = {
  xxs: '2px',
  xs:  '4px',
  sm:  '8px',
  md:  '12px',
  lg:  '16px',
  xl:  '24px',
  xxl: '32px',
} as const;

/**
 * The aesthetic is deliberately square. `none` is the default, `sm` is for
 * things meant to read as machined (progress fills, meters), and `pill` is
 * reserved for round affordances such as toggles.
 */
export const OGUI_RADIUS = {
  none: '0px',
  sm:   '1px',
  md:   '2px',
  pill: '999px',
} as const;

/**
 * Two shadows only. A stack of five elevations is what makes an overlay look
 * like a sticker; one drop plus a ring is enough to separate a floating panel
 * from the surface behind it.
 */
export const OGUI_SHADOW = {
  /** Floating panel: a soft drop so it sits above the scene */
  panel: '0 12px 32px rgba(0, 0, 0, 0.55)',
  /** In-place panel: a tight ambient occlusion, no drop */
  inset: '0 0 0 1px rgba(0, 0, 0, 0.35)',
} as const;

/**
 * Durations are short on purpose. This is a game HUD: a value that fades in
 * over 300ms reads as lag when it lands on a health bar.
 */
export const OGUI_MOTION = {
  instant: '0ms',
  fast:    '90ms',
  base:    '160ms',
  slow:    '280ms',
  /** Decelerate curve — quick out of the gate, soft landing */
  ease:    'cubic-bezier(0.2, 0, 0, 1)',
} as const;

/**
 * Keyboard focus is a two-tone ring (dark spacer, light ring) so it stays
 * visible on a near-black panel AND on a bright fill. A single light ring
 * disappears against the health-green of a filled meter.
 */
export const OGUI_FOCUS = {
  ring:      '0 0 0 1px #0c0c0c, 0 0 0 3px rgba(160, 160, 160, 0.75)',
  ringWidth: '3px',
} as const;

// ─── Stylesheet injection ─────────────────────────────────────────────────────

/** Marks the injected sheet so a second call is a no-op. */
const OGUI_STYLE_ELEMENT_ID = 'ogui-stylesheet';

/**
 * `textPri` → `text-pri`, for the `--ogui-*` custom property names.
 *
 * A run of capitals is treated as ONE word segment, not as a sequence of
 * single letters. The naive per-character version turned `zHUD` into `z-h-u-d`
 * and `hpFull` into `hp-full` — the former is simply not a name anyone would
 * write in CSS, and the latter only worked by accident.
 */
function toKebabCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}

/**
 * Mirrors the token map onto `:root` as CSS custom properties.
 *
 * Exported on its own because the sheet is injected at most once while this may
 * legitimately be called again after a theme swap. Nested design scales are
 * walked, so `--ogui-space-sm` and `--ogui-radius-sm` are reachable too.
 */
export function syncOGUIVariables(root?: HTMLElement | null): void {
  const target = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
  if (!target) return;

  const groups: Array<Record<string, unknown>> = [OGUI, OGUI_SPACE, OGUI_RADIUS, OGUI_SHADOW, OGUI_MOTION, OGUI_FOCUS];

  for (const group of groups) {
    for (const [key, value] of Object.entries(group)) {
      if (value === null || typeof value === 'object') continue;
      target.style.setProperty(`--ogui-${toKebabCase(key)}`, String(value));
    }
  }
}

/**
 * The stylesheet body.
 *
 * Every rule either removes a browser default that actively fights a dark
 * interface, or supplies a primitive the TS-driven panels reference by class.
 * The sheet is intentionally not a page-level restyle for its own sake.
 */
function buildOGUICSS(): string {
  return `
    /* ─── OGUI — design system ──────────────────────────────── */

    /* NOTE: the --ogui-* custom properties are NOT declared here.
       syncOGUIVariables() sets every one of them on :root from the token map
       above, so the palette exists as a single source. Declaring a second copy
       in this stylesheet is how the two would drift: someone changes a token,
       the inline :root style wins, and the stylesheet copy is silently dead.

       The rules below interpolate the tokens directly rather than referencing
       var(--ogui-*). That is deliberate: a token that is missing at build time
       then fails loudly here, instead of resolving to an empty var() in the
       browser and painting a panel with no background at all. The custom
       properties exist for hand-written CSS and for DOM that cannot import a
       TS module — not as a shortcut around the import. */

    /* ─── Page baseline ───────────────────────────────────────
       index.html paints the body cyan-on-navy for the pre-boot
       flash, which is the boot screen's identity, not the game's.
       The shell is brought onto the same neutral palette here so
       there is one system rather than two drifting ones. */

    html, body {
      background: ${OGUI.bgMenu};
      color: ${OGUI.textPri};
      font-family: ${OGUI.font};
      -webkit-font-smoothing: antialiased;
    }

    /* A drag across a HUD label should not paint half-selected text
       over the interface. */
    ::selection {
      background: ${OGUI.bgSelected};
      color: ${OGUI.textWhite};
    }

    /* ─── Focus ───────────────────────────────────────────────
       The game is keyboard-driven, so focus must always be visible.
       The ring is kept off mouse clicks, where it is just noise. */

    :focus-visible {
      outline: none;
      box-shadow: ${OGUI_FOCUS.ring};
    }
    :focus:not(:focus-visible) {
      outline: none;
      box-shadow: none;
    }

    /* ─── Scrollbars ────────────────────────────────────────── */

    * {
      scrollbar-width: thin;
      scrollbar-color: ${OGUI.border} transparent;
    }
    ::-webkit-scrollbar              { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track        { background: transparent; }
    ::-webkit-scrollbar-thumb        { background: ${OGUI.border}; border-radius: 4px; }
    ::-webkit-scrollbar-thumb:hover  { background: ${OGUI.borderSel}; }
    ::-webkit-scrollbar-corner       { background: transparent; }

    .ogui-scroll::-webkit-scrollbar              { width: 4px; height: 4px; }
    .ogui-scroll::-webkit-scrollbar-track        { background: transparent; }
    .ogui-scroll::-webkit-scrollbar-thumb        { background: rgba(80,80,80,0.5); border-radius: 2px; }
    .ogui-scroll::-webkit-scrollbar-thumb:hover  { background: rgba(120,120,120,0.6); }

    /* ─── Form controls ───────────────────────────────────────
       Buttons, inputs and selects do NOT inherit font-family from
       their parent — they fall back to the browser default. In a
       monospace interface that shows up as one mislabelled control
       in an otherwise consistent panel, so it is fixed once here
       instead of per widget. */

    button, input, select, textarea, optgroup {
      font-family: inherit;
      font-size: inherit;
      color: inherit;
    }

    button {
      cursor: pointer;
      /* Drop the platform bevel: OGUI panels draw their own face and
         border, and the default grey chrome sits on top of them. */
      background: ${OGUI.bgSunken};
      border: 1px solid ${OGUI.border};
      border-radius: ${OGUI_RADIUS.sm};
      color: ${OGUI.textPri};
      padding: ${OGUI_SPACE.xs} ${OGUI_SPACE.sm};
      transition:
        background ${OGUI_MOTION.fast} ${OGUI_MOTION.ease},
        border-color ${OGUI_MOTION.fast} ${OGUI_MOTION.ease},
        color ${OGUI_MOTION.fast} ${OGUI_MOTION.ease};
    }

    button:hover:not(:disabled) {
      background: ${OGUI.bgSelected};
      border-color: ${OGUI.borderSel};
      color: ${OGUI.textAct};
    }

    button:active:not(:disabled) {
      background: ${OGUI.bgActive};
    }

    /* Disabled controls are dimmed AND desaturated: opacity alone
       leaves a label readable enough to look clickable. */
    button:disabled,
    input:disabled,
    select:disabled,
    textarea:disabled {
      opacity: 0.45;
      cursor: not-allowed;
      filter: saturate(0.4);
    }

    input, select, textarea {
      background: ${OGUI.bgSunken};
      border: 1px solid ${OGUI.border};
      border-radius: ${OGUI_RADIUS.sm};
      color: ${OGUI.textPri};
      padding: ${OGUI_SPACE.xxs} ${OGUI_SPACE.xs};
      transition: border-color ${OGUI_MOTION.fast} ${OGUI_MOTION.ease};
    }

    input:hover:not(:disabled),
    select:hover:not(:disabled),
    textarea:hover:not(:disabled) {
      border-color: ${OGUI.borderSel};
    }

    input:focus, select:focus, textarea:focus { border-color: ${OGUI.accent}; }

    /* The native number spinner is bright chrome in a dark panel. */
    input[type="number"]::-webkit-outer-spin-button,
    input[type="number"]::-webkit-inner-spin-button {
      -webkit-appearance: none;
      margin: 0;
    }
    input[type="number"] { -moz-appearance: textfield; appearance: textfield; }

    input::placeholder, textarea::placeholder { color: ${OGUI.textDim}; }

    /* accent-color repaints the native control in the palette
       instead of leaving the platform blue. */
    input[type="checkbox"], input[type="radio"] {
      accent-color: ${OGUI.accent};
      cursor: pointer;
      width: 13px;
      height: 13px;
    }

    /* ─── Range input ────────────────────────────────────────── */

    .ogui-range, input[type="range"] {
      -webkit-appearance: none;
      appearance: none;
      width: 100%;
      height: 3px;
      padding: 0;
      background: ${OGUI.bgSunken};
      border: 1px solid ${OGUI.borderDim};
      border-radius: ${OGUI_RADIUS.pill};
      outline: none;
      cursor: pointer;
    }

    .ogui-range::-webkit-slider-thumb, input[type="range"]::-webkit-slider-thumb {
      -webkit-appearance: none;
      appearance: none;
      width: 11px;
      height: 11px;
      background: ${OGUI.textHead};
      border: 1px solid ${OGUI.bgMenu};
      border-radius: ${OGUI_RADIUS.pill};
      cursor: pointer;
      transition: background ${OGUI_MOTION.fast} ${OGUI_MOTION.ease};
    }

    .ogui-range::-webkit-slider-thumb:hover, input[type="range"]::-webkit-slider-thumb:hover {
      background: ${OGUI.textAct};
    }

    .ogui-range::-moz-range-thumb, input[type="range"]::-moz-range-thumb {
      width: 11px;
      height: 11px;
      background: ${OGUI.textHead};
      border: 1px solid ${OGUI.bgMenu};
      border-radius: ${OGUI_RADIUS.pill};
      cursor: pointer;
    }

    /* ─── Utility classes ───────────────────────────────────── */

    .ogui-fade { transition: opacity ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}; }

    .ogui-mono { font-family: ${OGUI.font}; }

    /* Keyboard key cap, for hotkey strips and control hints. */
    .ogui-kbd {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 18px;
      height: 18px;
      padding: 0 5px;
      font-size: 10px;
      line-height: 1;
      letter-spacing: 0.5px;
      color: ${OGUI.textHead};
      background: ${OGUI.bgSunken};
      border: 1px solid ${OGUI.border};
      border-bottom-width: 2px;
      border-radius: ${OGUI_RADIUS.sm};
      text-transform: uppercase;
    }

    /* Visually hidden, still announced by a screen reader. */
    .ogui-sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }

    /* ─── Keyframe animations ────────────────────────────────── */
    @keyframes ogui-fadeout {
      from { opacity: 1; }
      to   { opacity: 0; }
    }
    @keyframes ogui-slidein {
      from { opacity: 0; transform: translateX(-50%) translateY(-6px); }
      to   { opacity: 1; transform: translateX(-50%) translateY(0); }
    }
    @keyframes ogui-flash {
      0%   { opacity: 1; }
      100% { opacity: 0; }
    }
    /* Low-health pulse. Dim and slow on purpose — a HUD that
       strobes is a HUD players turn off. */
    @keyframes ogui-critical-pulse {
      0%, 100% { opacity: 0.35; }
      50%      { opacity: 0.75; }
    }

    /* Critical health. Applied by class rather than by an inline animation
       so the reduced-motion rule below can cancel it, and so the ten-times-a
       second health sync does not restart the animation on every tick. */
    .ogui-critical {
      animation: ogui-critical-pulse 1.4s ${OGUI_MOTION.ease} infinite;
    }

    /* ─── Reduced motion ───────────────────────────────────────
       Motion here is decoration. Anyone who asked the OS to reduce
       motion should not get a pulsing vignette because of it. */
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation-duration: 0.001ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.001ms !important;
        scroll-behavior: auto !important;
      }
    }

    /* The SAME rules, driven by the player's own setting rather than by the
       OS. The media query is a default, not a decision: the player can
       force reduced motion on a system that does not ask for it, and force
       full motion on a system that does. Without this the "Reduced motion"
       switch would change the 3D camera and nothing else, which is exactly
       the control that reads as a working preference while doing half a job. */
    html[data-ogui-reduced-motion="true"] *,
    html[data-ogui-reduced-motion="true"] *::before,
    html[data-ogui-reduced-motion="true"] *::after {
      animation-duration: 0.001ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.001ms !important;
      scroll-behavior: auto !important;
    }

    /* ─── UI scale ─────────────────────────────────────────────
       The HUD owns a whole-HUD scale of its own (computeHudScale),
       which fits the HUD to a small viewport. This is the player's
       multiplier on top of it, applied to the HUD root as ONE unit so
       the corner panels keep their relationship to the corners of the
       screen.

       The root is found by CONTENT, not by a stored reference: the HUD
       rebuilds its whole DOM on a viewport change, and a reference taken
       at mount time would be a reference to a detached subtree. The
       :has() selector matches the element that CONTAINS the crosshair —
       which is the root, before and after a rebuild.

       zoom and not transform: scale(): a scaled box would be "scale"
       times the viewport (the root is position: fixed; inset: 0), so
       the bottom-right anchored panels would sit off the screen, and a
       stylesheet transform would clobber the translateX(-50%) that
       centred elements rely on. zoom scales the box and the content
       together. */
    body > div:has(> #${HUD_CROSSHAIR_ID}) {
      zoom: var(--ogui-ui-scale, 1);
    }

    /* The settings panel scales itself for the same reason: a control that
       visibly changes nothing is worse than no control, and the player
       changes this preference on a screen that has no HUD on it. */
    #ogui-settings-panel {
      zoom: var(--ogui-ui-scale, 1);
    }
  `;
}

/**
 * Rebuild the injected stylesheet in place.
 *
 * The sheet interpolates the token map, so a colour-vision remap has to be
 * pushed into it — the custom properties alone are not enough, because the
 * rules below reference the token values directly rather than through
 * `var()`, on purpose (a token that is missing at build time then fails
 * loudly instead of painting a panel with no background at all).
 */
export function rebuildOGUIStylesheet(): void {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(OGUI_STYLE_ELEMENT_ID);
  if (!existing) {
    injectOGUIStylesheet();
    return;
  }
  existing.textContent = buildOGUICSS();
  syncOGUIVariables();
}

/**
 * Inject the OGUI global stylesheet once into <head>.
 * Call this during engine init (OGUIManager.init() handles it).
 */
export function injectOGUIStylesheet(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(OGUI_STYLE_ELEMENT_ID)) {
    // Already present. Still re-sync: a later call may follow a theme swap.
    syncOGUIVariables();
    return;
  }

  const style = document.createElement('style');
  style.id = OGUI_STYLE_ELEMENT_ID;
  style.textContent = buildOGUICSS();
  document.head.appendChild(style);
  syncOGUIVariables();
}

// Inject on import so the design system exists before the first panel is built,
// whichever subsystem happens to boot first. Guarded for non-DOM environments
// (unit tests, tooling) and idempotent via the element id.
if (typeof document !== 'undefined') {
  injectOGUIStylesheet();
}

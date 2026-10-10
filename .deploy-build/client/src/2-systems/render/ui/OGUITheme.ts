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
  `;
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

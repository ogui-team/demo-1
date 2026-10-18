/**
 * HUDSystemConstants.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * Module-level constants formerly defined inline in HUDSystem.ts.
 * No behaviour changes — every value is identical.
 */

import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import type { HUDTheme } from './HUDSystemTypes';

/** XP bar accent. Health is green, shield is blue, ammo is amber — XP is its own meter. */
export const XP_BAR_FILL = '#9b6bff';

/** PS1-style color palette for UI elements. Default theme applied when none provided. */
export const DEFAULT_THEME: HUDTheme = {
  healthFull: OGUI.hpFull,
  healthMid: OGUI.hpMid,
  healthLow: OGUI.hpLow,
  text: OGUI.textPri,
  background: OGUI.bgBase,
  accent: OGUI.accent,
  panel: OGUI.bgPanel,
  border: OGUI.borderDim,
  shadow: 'rgba(0, 0, 0, 0.8)',
  damageFlash: OGUI.dmgFlash,
  crosshair: OGUI.textPri,
  notification: OGUI.textPri,
  atmosphere: 'transparent',
};

/** Space between a panel and the screen edge. */
export const HUD_GUTTER = '14px';
/** Extra gutter when panels stack vertically. */
export const HUD_GUTTER_STACK = '46px';

/** Shortest viewport dimension the HUD geometry is designed against. */
export const HUD_REFERENCE_MIN_DIM = 720;
/** Smallest scale applied, so a small phone keeps readable hit areas. */
export const HUD_SCALE_MIN = 0.62;
/** Largest scale applied: the design size. Never upscaled. */
export const HUD_SCALE_MAX = 1;

/** The style properties whose px tokens are multiplied by the HUD scale. */
export const HUD_SCALABLE_PROPS: ReadonlySet<string> = new Set([
  'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight',
  'top', 'left', 'right', 'bottom', 'inset',
  'fontSize', 'letterSpacing', 'lineHeight',
  'padding', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'gap', 'rowGap', 'columnGap',
  'border', 'borderWidth', 'borderTopWidth', 'borderRightWidth',
  'borderBottomWidth', 'borderLeftWidth',
  'borderRadius', 'outline', 'outlineWidth', 'outlineOffset',
  'flexBasis', 'textIndent', 'boxShadow', 'textShadow',
]);

/** Rounds left before the ammo readout is treated as "low" and turns red. */
export const LOW_AMMO_THRESHOLD = 3;
/** HP fraction below which the health bar is considered critical. */
export const CRITICAL_HP_FRACTION = 0.25;

/** The one border the eye should follow around the HUD: a hairline plus a drop shadow. */
export const PANEL_BOX_SHADOW = '0 2px 10px rgba(0, 0, 0, 0.55)';

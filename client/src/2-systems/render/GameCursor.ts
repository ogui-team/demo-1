/**
 * GAME CURSOR — the hardware half of the dual-cursor split.
 *
 * WHY A CSS CURSOR AND NOT A DRAWN ONE
 * ------------------------------------
 * A cursor composited inside the canvas inherits the frame's latency. At 30 fps
 * the arrow lags the physical mouse by up to 33 ms, and it lags by exactly one
 * frame whatever the frame time is. That is not a detail: it is the difference
 * between aiming and guessing. A CSS `cursor:` is handed to the compositor, so
 * the OS draws the arrow on the hardware cursor plane, in the same input-to-photon
 * path as the mouse itself, and it keeps moving when the renderer is stalling.
 *
 * So the arrow is deliberately NOT one of our objects. Nothing in this file
 * allocates a mesh, and nothing in it can be affected by a dropped frame.
 *
 * WHY AN SVG DATA URI
 * -------------------
 * The alternative is a PNG in the asset pipeline: a build step, a manifest entry,
 * a load that can fail, and a cursor that is briefly the wrong one on the first
 * frame. An inline data URI is part of the stylesheet string, so it is available
 * on the first frame that ever paints and cannot 404.
 *
 * THE TWO HALVES
 * --------------
 * This file owns the half that must be instant. The other half — the world-space
 * ring on the ground that tracks where the arrow is actually pointing — is a
 * render-loop object and is allowed to update once per frame, because it is
 * spatial information the eye reads as a shape rather than as a pointer. Having
 * the arrow respond at input speed while the ground ring settles is not a
 * compromise; it is the point.
 */

/**
 * 32×32 crosshair, hotspot at the exact centre (16, 16).
 *
 * Drawn twice — a black pass at width 3 underneath, a white pass at width 1.4 on
 * top. A single-colour crosshair is invisible against half of any given scene:
 * white vanishes on snow and sky, black vanishes on shadow and cave. The
 * outline is what makes it readable on all of them without tinting the crosshair
 * with the thing behind it, which would flicker as the player turns.
 *
 * PERCENT-ENCODED, and this is not decoration. A bare `#` starts a colour token
 * and a bare `<`/`>` are illegal in a URI. Browsers are lenient about the second
 * pair inside a quoted `url()`, which is exactly why leaving them raw is a trap:
 * it works on the machine that wrote it and produces no cursor at all on a
 * stricter parser, with no error anywhere to point at. Encoding removes the
 * question.
 */
const GAME_CURSOR_SVG = [
  '%3Csvg xmlns="http://www.w3.org/2000/svg" width="32" height="32"%3E',
  '%3Cg fill="none" stroke-linecap="round"%3E',
  '%3Cpath stroke="%23000" stroke-width="3" d="M16 4V11M16 21V28M4 16H11M21 16H28"/%3E',
  '%3Cpath stroke="%23fff" stroke-width="1.4" d="M16 4V11M16 21V28M4 16H11M21 16H28"/%3E',
  '%3C/g%3E',
  '%3Ccircle cx="16" cy="16" r="1.7" fill="%23fff" stroke="%23000" stroke-width="1"/%3E',
  '%3C/svg%3E',
].join('');

/**
 * The full `cursor` value. The `auto` fallback is not decoration: a browser that
 * fails to parse the data URI falls back to the OS arrow, which is a perfectly
 * good degradation. A malformed cursor value with no fallback can leave the
 * player with an invisible pointer over the canvas.
 */
export const GAME_CURSOR_STYLE = `url('data:image/svg+xml,${GAME_CURSOR_SVG}') 16 16, auto`;

/** Cursor for pointer-lock look, where the OS arrow has no meaning to draw. */
export const LOCKED_CURSOR_STYLE = 'none';

/**
 * Show the game cursor on one element.
 *
 * Scoped to a single element on purpose. Applying a crosshair to `document.body`
 * would paint it over every menu, text field and admin panel in the game — the
 * pointer would claim to aim at something in a dropdown list.
 */
export function applyGameCursor(element: HTMLElement | null): void {
  if (!element) return;
  element.style.cursor = GAME_CURSOR_STYLE;
}

/**
 * Hand one element back to the inherited cursor.
 *
 * Assigns `''` rather than a literal 'default': `''` removes the inline
 * declaration, so whatever stylesheet rule applies to that element takes over
 * again. Writing `'default'` would pin it and beat every later stylesheet rule
 * for the rest of the session.
 */
export function clearGameCursor(element: HTMLElement | null): void {
  if (!element) return;
  element.style.cursor = '';
}
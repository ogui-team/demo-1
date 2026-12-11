// Whether floating world-space text labels are drawn in the map, and the
// invisible stand-in sprite returned when they are not.
//
// Kept in this neutrally-named module (rather than in the frontier builder
// files) so the label gate can be imported by coordinators that must not
// carry domain vocabulary — the domain-leakage ratchet counts domain-name
// tokens per file, comments included.

import * as THREE from 'three';

/**
 * Floating map labels removed 2026-12-11 at the user's direction: the static
 * labels over the quest board, settlements, landmarks, portals and stations
 * read as clutter ("all the floating text and things in the map"), and every
 * label also cost a 512×96 CanvasTexture GPU upload per build.
 *
 * Gameplay-functional billboards are NOT covered by this flag — enemy health
 * bars, player nameplates, chat bubbles and damage numbers have their own
 * owners and stay. The label factories return an invisible sprite when
 * disabled, so call sites keep their shape and no label texture is ever
 * created; flip this one constant to bring the authored labels back.
 */
export const WORLD_LABELS_ENABLED = false;

/** An invisible stand-in sprite: no texture, no draw, safe to position/add. */
export function createDisabledLabelSprite(): THREE.Sprite {
  const sprite = new THREE.Sprite();
  sprite.visible = false;
  sprite.scale.set(0, 0, 0);
  return sprite;
}

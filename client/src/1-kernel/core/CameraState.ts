/**
 * 1-kernel/core/CameraState.ts
 *
 * Camera authority state holder for kernel & runtime systems.
 * Zero upward dependencies.
 */

export type CameraAuthority = 'menu' | 'game' | 'editor' | 'snapshot';

let currentCameraAuthority: CameraAuthority = 'game';

export function getCameraAuthority(): CameraAuthority {
  return currentCameraAuthority;
}

export function setCameraAuthority(authority: CameraAuthority): void {
  currentCameraAuthority = authority;
}

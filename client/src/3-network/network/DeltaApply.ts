export interface DeltaApplyBase {
  [key: string]: any;
}

export function applyDelta(base: any, delta: any, dirtyMask?: number): any {
  const out = { ...base }
  if (!delta) return out
  // apply provided fields
  for (const key of Object.keys(delta)) {
    if (key !== 'dirtyMask' && key !== 'id') out[key] = delta[key]
  }
  if (delta.position) out.position = { ...delta.position }
  return out
}

export function applyDirtyMask(base: any, delta: any, mask: number): any {
  const out = { ...base }
  if (mask & 1) if (delta.position) out.position = delta.position
  if (mask & 2) if (delta.health !== undefined) out.health = delta.health
  if (mask & 4) if (delta.anim !== undefined) out.anim = delta.anim
  if (mask & 8) if (delta.transform !== undefined) out.transform = delta.transform
  return out
}

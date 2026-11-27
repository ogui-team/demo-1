// File: client/src/1-kernel/core/replication/Replication.ts
//
// Milestone 23 — replication setup flags + network degradation simulator +
// authority classification. Pure.

export type NetMode = 'replicated' | 'replicated-using' | 'skip-owner';
export interface FieldNetFlag { field: string; mode: NetMode; repNotify?: string }

export type Authority = 'client-owned' | 'server-owned' | 'autonomous-proxy' | 'simulated-proxy';

export interface NetworkProfile {
  rttMs: number;
  packetLoss: number; // 0..1
  reorder: boolean;
}

export type DeliveryResult = 'ok' | 'lost' | 'reordered';

/** Simulate one packet delivery under a degradation profile. */
export function simulateDelivery(profile: NetworkProfile, rng: () => number = Math.random): DeliveryResult {
  if (rng() < profile.packetLoss) return 'lost';
  if (profile.reorder && rng() < 0.5) return 'reordered';
  return 'ok';
}

/** Rounds an RTT into a tick count at a given tick rate. */
export function rttTicks(rttMs: number, tickRateHz: number): number {
  if (tickRateHz <= 0) return 0;
  return Math.max(0, Math.round((rttMs / 1000) * tickRateHz));
}

/** Fields to replicate for a component under a mode. */
export function fieldsToReplicate(flags: FieldNetFlag[]): FieldNetFlag[] {
  return flags.filter((flag) => flag.mode === 'replicated' || flag.mode === 'replicated-using');
}

/** The authority badge colour token for an entity. */
export function authorityColor(authority: Authority): string {
  switch (authority) {
    case 'client-owned': return '#4caf50';
    case 'server-owned': return '#f44336';
    case 'autonomous-proxy': return '#2196f3';
    case 'simulated-proxy': return '#9c27b0';
  }
}
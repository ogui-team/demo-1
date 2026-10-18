/**
 * Capability negotiation for cross-play (web + native) clients.
 *
 * The server is authoritative; clients differ only in asset quality tier and
 * transport. This module is the single source of truth for what a client can
 * do and what the server will accept. Both sides import from
 * `packages/shared-contracts` so the wire contract cannot drift.
 */

export const PROTOCOL_VERSION = 1 as const;
export type ProtocolVersion = typeof PROTOCOL_VERSION;

export type RenderBackendKind = 'webgl2' | 'webgpu';
export type AssetQualityTier = 'low' | 'medium' | 'high' | 'ultra';
export type TransportKind = 'websocket' | 'webtransport' | 'webrtc';

export interface ClientCapabilities {
  protocolVersion: number;
  renderBackend: RenderBackendKind;
  assetQualityTier: AssetQualityTier;
  supportsSharedArrayBuffer: boolean;
  supportsOffscreenCanvas: boolean;
  supportsWebTransport: boolean;
  isNative: boolean;
  platform: 'web' | 'windows' | 'macos' | 'linux';
  maxTextureSize?: number;
  deviceMemoryGB?: number;
}

export interface ServerCapabilities {
  protocolVersion: number;
  supportedAssetQualityTiers: readonly AssetQualityTier[];
  supportedTransports: readonly TransportKind[];
  maxPlayers: number;
  features: readonly string[];
}

export interface CapabilityNegotiationRequest {
  type: 'CAPABILITY_NEGOTIATION_REQUEST';
  client: ClientCapabilities;
}

export interface CapabilityNegotiationResponse {
  type: 'CAPABILITY_NEGOTIATION_RESPONSE';
  accepted: boolean;
  agreedProtocolVersion: number;
  agreedAssetQualityTier: AssetQualityTier;
  agreedTransport: TransportKind;
  server: ServerCapabilities;
  reason?: string;
}

const TIER_RANK: Record<AssetQualityTier, number> = {
  low: 0,
  medium: 1,
  high: 2,
  ultra: 3,
};

/**
 * Pure negotiation: pick the highest asset quality tier both sides support
 * (never above what the client requested) and the best shared transport.
 * Returns `accepted: false` when protocol versions are incompatible.
 */
export function negotiateCapabilities(
  client: ClientCapabilities,
  server: ServerCapabilities,
): CapabilityNegotiationResponse {
  if (client.protocolVersion !== server.protocolVersion) {
    // Allow a server that advertises a higher protocol to accept an older
    // client only when the major version matches.
    const clientMajor = Math.floor(client.protocolVersion);
    const serverMajor = Math.floor(server.protocolVersion);
    if (clientMajor !== serverMajor) {
      return {
        type: 'CAPABILITY_NEGOTIATION_RESPONSE',
        accepted: false,
        agreedProtocolVersion: server.protocolVersion,
        agreedAssetQualityTier: 'low',
        agreedTransport: 'websocket',
        server,
        reason: `protocol version mismatch: client ${client.protocolVersion} vs server ${server.protocolVersion}`,
      };
    }
  }

  const requestedRank = TIER_RANK[client.assetQualityTier];
  let agreedTier: AssetQualityTier = 'low';
  for (const tier of server.supportedAssetQualityTiers) {
    if (TIER_RANK[tier] <= requestedRank && TIER_RANK[tier] >= TIER_RANK[agreedTier]) {
      agreedTier = tier;
    }
  }

  const preferredTransport: TransportKind = client.supportsWebTransport
    ? 'webtransport'
    : 'websocket';
  const agreedTransport: TransportKind = server.supportedTransports.includes(preferredTransport)
    ? preferredTransport
    : (server.supportedTransports[0] ?? 'websocket');

  if (!server.supportedTransports.includes(agreedTransport)) {
    return {
      type: 'CAPABILITY_NEGOTIATION_RESPONSE',
      accepted: false,
      agreedProtocolVersion: server.protocolVersion,
      agreedAssetQualityTier: agreedTier,
      agreedTransport: 'websocket',
      server,
      reason: 'no shared transport',
    };
  }

  return {
    type: 'CAPABILITY_NEGOTIATION_RESPONSE',
    accepted: true,
    agreedProtocolVersion: server.protocolVersion,
    agreedAssetQualityTier: agreedTier,
    agreedTransport,
    server,
  };
}

export function isProtocolCompatible(client: ClientCapabilities, server: ServerCapabilities): boolean {
  return Math.floor(client.protocolVersion) === Math.floor(server.protocolVersion);
}

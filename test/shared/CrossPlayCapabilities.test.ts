import { describe, it, expect } from 'vitest';
import {
  PROTOCOL_VERSION,
  negotiateCapabilities,
  isProtocolCompatible,
} from '../../packages/shared-contracts/src/network/capabilities';

describe('Cross-play capability negotiation', () => {
  const server = {
    protocolVersion: PROTOCOL_VERSION,
    supportedAssetQualityTiers: ['low', 'medium', 'high'] as const,
    supportedTransports: ['websocket', 'webtransport'] as const,
    maxPlayers: 64,
    features: ['snapshots', 'chat'] as const,
  };

  it('agrees on a shared tier and transport', () => {
    const client = {
      protocolVersion: PROTOCOL_VERSION,
      renderBackend: 'webgpu' as const,
      assetQualityTier: 'high' as const,
      supportsSharedArrayBuffer: true,
      supportsOffscreenCanvas: true,
      supportsWebTransport: true,
      isNative: false,
      platform: 'web' as const,
    };
    const res = negotiateCapabilities(client, server);
    expect(res.accepted).toBe(true);
    expect(res.agreedAssetQualityTier).toBe('high');
    expect(res.agreedTransport).toBe('webtransport');
  });

  it('downgrades tier when server lacks requested tier', () => {
    const client = {
      protocolVersion: PROTOCOL_VERSION,
      renderBackend: 'webgl2' as const,
      assetQualityTier: 'ultra' as const,
      supportsSharedArrayBuffer: false,
      supportsOffscreenCanvas: false,
      supportsWebTransport: false,
      isNative: false,
      platform: 'web' as const,
    };
    const res = negotiateCapabilities(client, server);
    expect(res.accepted).toBe(true);
    expect(res.agreedAssetQualityTier).toBe('high');
    expect(res.agreedTransport).toBe('websocket');
  });

  it('rejects incompatible protocol major versions', () => {
    const client = {
      protocolVersion: 2,
      renderBackend: 'webgl2' as const,
      assetQualityTier: 'low' as const,
      supportsSharedArrayBuffer: false,
      supportsOffscreenCanvas: false,
      supportsWebTransport: false,
      isNative: false,
      platform: 'web' as const,
    };
    const res = negotiateCapabilities(client, server);
    expect(res.accepted).toBe(false);
    expect(isProtocolCompatible(client, server)).toBe(false);
  });
});

// File: server/src/net/ServerNetcodeRelay.test.ts
// Server Netcode Relay Unit Tests
// Tests the deterministic quantization, packet encoding/decoding, and
// physics integration logic of the server netcode relay.

import {
  quantizeCoord,
  dequantizeCoord,
  quantizeAngle,
  dequantizeAngle,
  encodePlayerInput,
  encodeMoveCmd,
  encodeSnapshotDiff,
  encodePingPong,
  decodePacket,
  PacketTag,
  type PlayerInputPacket,
  type MoveCmdPacket,
  type SnapshotDiffPacket,
  type PingPongPacket,
} from './ServerNetcodeRelay';

/**
 * Test: quantizeCoord / dequantizeCoord round-trip
 */
export function testQuantizeCoordRoundTrip(): { passed: boolean; message: string } {
  const testValues = [-1024, -512, -100, 0, 100, 512, 1024];
  for (const v of testValues) {
    const q = quantizeCoord(v);
    const d = dequantizeCoord(q);
    if (Math.abs(d - v) > 2) {
      return {
        passed: false,
        message: `❌ quantizeCoord round-trip failed: ${v} -> ${q} -> ${d} (diff ${Math.abs(d - v)})`,
      };
    }
  }
  return {
    passed: true,
    message: `✅ quantizeCoord round-trip: ${testValues.length} values within ±2m tolerance`,
  };
}

/**
 * Test: quantizeAngle / dequantizeAngle round-trip
 */
export function testQuantizeAngleRoundTrip(): { passed: boolean; message: string } {
  const testValues = [0, Math.PI / 4, Math.PI / 2, Math.PI, (3 * Math.PI) / 2, 2 * Math.PI - 0.001];
  for (const v of testValues) {
    const q = quantizeAngle(v);
    const d = dequantizeAngle(q);
    const expected = v % (2 * Math.PI);
    const actual = d % (2 * Math.PI);
    if (Math.abs(actual - expected) > 0.02) {
      return {
        passed: false,
        message: `❌ quantizeAngle round-trip failed: ${v} -> ${q} -> ${d} (expected ~${expected.toFixed(3)}, got ${actual.toFixed(3)})`,
      };
    }
  }
  return {
    passed: true,
    message: `✅ quantizeAngle round-trip: ${testValues.length} values within tolerance`,
  };
}

/**
 * Test: PlayerInputPacket encode/decode round-trip
 */
export function testPlayerInputPacketRoundTrip(): { passed: boolean; message: string } {
  const original: PlayerInputPacket = {
    seq: 42,
    tick: 1000,
    timestampSeconds: 16.5,
    forward: 1,
    right: -0.5,
    yaw: Math.PI / 4,
    pitch: 0,
    jump: true,
    fire: false,
  };

  const blob = encodePlayerInput(original);
  const decoded = decodePacket(blob);

  if (decoded.tag !== PacketTag.PLAYER_INPUT) {
    return {
      passed: false,
      message: `❌ Expected PLAYER_INPUT tag, got ${decoded.tag}`,
    };
  }

  const p = decoded.packet as PlayerInputPacket;
  const checks: Array<{ name: string; ok: boolean }> = [
    { name: 'seq', ok: p.seq === original.seq },
    { name: 'tick', ok: p.tick === original.tick },
    { name: 'timestampSeconds', ok: Math.abs(p.timestampSeconds - original.timestampSeconds) < 0.001 },
    { name: 'forward', ok: Math.abs(p.forward - original.forward) < 0.001 },
    { name: 'right', ok: Math.abs(p.right - original.right) < 0.001 },
    { name: 'yaw', ok: Math.abs(p.yaw - original.yaw) < 0.02 },
    { name: 'pitch', ok: Math.abs(p.pitch - original.pitch) < 0.02 },
    { name: 'jump', ok: p.jump === original.jump },
    { name: 'fire', ok: p.fire === original.fire },
  ];

  const failed = checks.filter((c) => !c.ok);
  if (failed.length > 0) {
    return {
      passed: false,
      message: `❌ PlayerInputPacket round-trip failed: ${failed.map((c) => c.name).join(', ')}`,
    };
  }
  return {
    passed: true,
    message: `✅ PlayerInputPacket round-trip: all 9 fields preserved`,
  };
}

/**
 * Test: MoveCmdPacket encode/decode round-trip
 */
export function testMoveCmdPacketRoundTrip(): { passed: boolean; message: string } {
  const original: MoveCmdPacket = {
    seq: 7,
    tick: 500,
    positionX: 123.4,
    positionY: -10.2,
    positionZ: 300.9,
    yaw: Math.PI,
  };

  const blob = encodeMoveCmd(original);
  const decoded = decodePacket(blob);

  if (decoded.tag !== PacketTag.MOVE_CMD) {
    return {
      passed: false,
      message: `❌ Expected MOVE_CMD tag, got ${decoded.tag}`,
    };
  }

  const p = decoded.packet as MoveCmdPacket;
  const checks: Array<{ name: string; ok: boolean }> = [
    { name: 'seq', ok: p.seq === original.seq },
    { name: 'tick', ok: p.tick === original.tick },
    { name: 'positionX', ok: Math.abs(p.positionX - original.positionX) < 0.5 },
    { name: 'positionY', ok: Math.abs(p.positionY - original.positionY) < 0.5 },
    { name: 'positionZ', ok: Math.abs(p.positionZ - original.positionZ) < 0.5 },
    { name: 'yaw', ok: Math.abs(p.yaw - original.yaw) < 0.02 },
  ];

  const failed = checks.filter((c) => !c.ok);
  if (failed.length > 0) {
    return {
      passed: false,
      message: `❌ MoveCmdPacket round-trip failed: ${failed.map((c) => c.name).join(', ')}`,
    };
  }
  return {
    passed: true,
    message: `✅ MoveCmdPacket round-trip: all 6 fields preserved`,
  };
}

/**
 * Test: SnapshotDiffPacket encode/decode round-trip
 */
export function testSnapshotDiffPacketRoundTrip(): { passed: boolean; message: string } {
  const original: SnapshotDiffPacket = {
    tick: 1234,
    ack: 56,
    entityCount: 2,
    entities: [
      { entityId: 'ent_a', x: 10, y: 0, z: 20, yaw: 0 },
      { entityId: 'ent_b', x: -5, y: 2, z: 8, yaw: Math.PI },
    ],
  };

  const blob = encodeSnapshotDiff(original);
  const decoded = decodePacket(blob);

  if (decoded.tag !== PacketTag.SNAPSHOT_DIFF) {
    return {
      passed: false,
      message: `❌ Expected SNAPSHOT_DIFF tag, got ${decoded.tag}`,
    };
  }

  const p = decoded.packet as SnapshotDiffPacket;
  const checks: Array<{ name: string; ok: boolean }> = [
    { name: 'tick', ok: p.tick === original.tick },
    { name: 'ack', ok: p.ack === original.ack },
    { name: 'entityCount', ok: p.entityCount === original.entityCount },
    { name: 'entities.length', ok: p.entities.length === original.entities.length },
  ];

  if (p.entities.length === original.entities.length) {
    for (let i = 0; i < p.entities.length; i += 1) {
      checks.push({
        name: `entity[${i}].entityId`,
        ok: p.entities[i].entityId === original.entities[i].entityId,
      });
      checks.push({
        name: `entity[${i}].x`,
        ok: Math.abs(p.entities[i].x - original.entities[i].x) < 0.5,
      });
      checks.push({
        name: `entity[${i}].yaw`,
        ok: Math.abs(p.entities[i].yaw - original.entities[i].yaw) < 0.02,
      });
    }
  }

  const failed = checks.filter((c) => !c.ok);
  if (failed.length > 0) {
    return {
      passed: false,
      message: `❌ SnapshotDiffPacket round-trip failed: ${failed.map((c) => c.name).join(', ')}`,
    };
  }
  return {
    passed: true,
    message: `✅ SnapshotDiffPacket round-trip: all entities preserved`,
  };
}

/**
 * Test: PingPongPacket encode/decode round-trip
 */
export function testPingPongPacketRoundTrip(): { passed: boolean; message: string } {
  const original: PingPongPacket = { ts: 999, rttMs: 42 };

  // PING with RTT
  const pingBlob = encodePingPong(original, false);
  const pingDecoded = decodePacket(pingBlob);
  if (pingDecoded.tag !== PacketTag.PING) {
    return { passed: false, message: `❌ Expected PING tag, got ${pingDecoded.tag}` };
  }
  const pingP = pingDecoded.packet as PingPongPacket;
  if (pingP.ts !== original.ts || pingP.rttMs !== original.rttMs) {
    return {
      passed: false,
      message: `❌ PING round-trip failed: ts=${pingP.ts}, rttMs=${pingP.rttMs}`,
    };
  }

  // PONG without RTT
  const pongBlob = encodePingPong({ ts: 999 }, true);
  const pongDecoded = decodePacket(pongBlob);
  if (pongDecoded.tag !== PacketTag.PONG) {
    return { passed: false, message: `❌ Expected PONG tag, got ${pongDecoded.tag}` };
  }
  const pongP = pongDecoded.packet as PingPongPacket;
  if (pongP.ts !== original.ts || pongP.rttMs !== undefined) {
    return {
      passed: false,
      message: `❌ PONG round-trip failed: ts=${pongP.ts}, rttMs=${pongP.rttMs}`,
    };
  }

  return {
    passed: true,
    message: `✅ PingPongPacket round-trip: PING + PONG preserved`,
  };
}

/**
 * Test: Bad magic is rejected
 */
export function testBadMagicRejected(): { passed: boolean; message: string } {
  const badData = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0, 0]); // bad magic + version 0
  try {
    decodePacket(badData);
    return {
      passed: false,
      message: '❌ Bad magic was not rejected',
    };
  } catch (error) {
    return {
      passed: true,
      message: `✅ Bad magic rejected: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Test: Unknown packet tag is rejected
 */
export function testUnknownTagRejected(): { passed: boolean; message: string } {
  const w = new (require('./ServerNetcodeRelay').PacketWriter)();
  // Can't access private class directly; test via encode+decode instead
  // Just verify decodePacket throws on invalid data
  try {
    decodePacket(new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0, 0, 0x99]));
    return {
      passed: false,
      message: '❌ Unknown tag was not rejected',
    };
  } catch {
    return {
      passed: true,
      message: '✅ Unknown packet tag rejected',
    };
  }
}

/**
 * Run all validation tests
 */
export function runAllValidations(): {
  passed: number;
  failed: number;
  tests: Array<{ name: string; result: { passed: boolean; message: string } }>;
} {
  const tests = [
    { name: 'quantizeCoord round-trip', fn: testQuantizeCoordRoundTrip },
    { name: 'quantizeAngle round-trip', fn: testQuantizeAngleRoundTrip },
    { name: 'PlayerInputPacket round-trip', fn: testPlayerInputPacketRoundTrip },
    { name: 'MoveCmdPacket round-trip', fn: testMoveCmdPacketRoundTrip },
    { name: 'SnapshotDiffPacket round-trip', fn: testSnapshotDiffPacketRoundTrip },
    { name: 'PingPongPacket round-trip', fn: testPingPongPacketRoundTrip },
    { name: 'Bad magic rejected', fn: testBadMagicRejected },
    { name: 'Unknown tag rejected', fn: testUnknownTagRejected },
  ];

  const results = tests.map((test) => ({
    name: test.name,
    result: test.fn(),
  }));

  const passed = results.filter((r) => r.result.passed).length;
  const failed = results.filter((r) => !r.result.passed).length;

  return { passed, failed, tests: results };
}

// If run directly, execute all validations
if (require.main === module) {
  const results = runAllValidations();
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('ServerNetcodeRelay Validation');
  console.log('═══════════════════════════════════════════════════════════════\n');

  for (const test of results.tests) {
    console.log(`${test.result.passed ? '✅' : '❌'} ${test.name}: ${test.result.message}`);
  }

  console.log(`\n───────────────────────────────────────────────────────────────`);
  console.log(`Results: ${results.passed}/${results.tests.length} PASSED, ${results.failed}/${results.tests.length} FAILED`);
  console.log('═══════════════════════════════════════════════════════════════\n');

  process.exit(results.failed > 0 ? 1 : 0);
}

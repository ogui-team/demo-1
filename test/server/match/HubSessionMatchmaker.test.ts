// File: test/server/match/HubSessionMatchmaker.test.ts
// Unit tests for HubSessionMatchmaker

import { describe, expect, it, vi } from 'vitest';
import { HubSessionMatchmaker } from '../../../server/src/match/HubSessionMatchmaker';

// Mock dependencies (explicit; matchmaker is an allocation layer, not live netcode)
const mockNetcode = {
  broadcastBinary: vi.fn(),
};

const mockDb = {};

function createTestMatchmaker() {
  return new HubSessionMatchmaker({
    maxPlayersPerHub: 50,
    defaultWorldSeed: 0x9e3779b9,
    netcode: mockNetcode as any,
    db: mockDb as any,
  });
}

describe('HubSessionMatchmaker', () => {
  it('should initialize with default values', () => {
    const mm = createTestMatchmaker();
    expect(mm.playerCount).toBe(0);
    expect(mm.roomCount).toBe(0);
    expect(mm.hubCount).toBe(0);
  });

  it('should join a player to a hub', () => {
    const mm = createTestMatchmaker();
    const result = mm.joinRoom('player1', 'char1');
    expect(result.success).toBe(true);
    expect(result.roomId).toBeDefined();
    expect(result.hubId).toBeDefined();
    expect(result.error).toBeUndefined();
    expect(mm.playerCount).toBe(1);
  });

  it('should not allow duplicate joins', () => {
    const mm = createTestMatchmaker();
    mm.joinRoom('player1', 'char1');
    const result = mm.joinRoom('player1', 'char2');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Player already in a room');
  });

  it('should leave a room', () => {
    const mm = createTestMatchmaker();
    mm.joinRoom('player1', 'char1');
    expect(mm.playerCount).toBe(1);
    expect(mm.leaveRoom('player1')).toBe(true);
    expect(mm.playerCount).toBe(0);
    expect(mm.leaveRoom('player1')).toBe(false);
  });

  it('should get player room', () => {
    const mm = createTestMatchmaker();
    const result = mm.joinRoom('player1', 'char1');
    expect(mm.getPlayerRoom('player1')).toBe(result.roomId);
    expect(mm.getPlayerRoom('nonexistent')).toBeUndefined();
  });

  it('should get room by id', () => {
    const mm = createTestMatchmaker();
    const result = mm.joinRoom('player1', 'char1');
    const room = mm.getRoom(result.roomId!);
    expect(room).toBeDefined();
    expect(room!.id).toBe(result.roomId);
    expect(mm.getRoom('nonexistent')).toBeUndefined();
  });

  it('should get players in room', () => {
    const mm = createTestMatchmaker();
    mm.joinRoom('player1', 'char1');
    mm.joinRoom('player2', 'char2');
    const players = mm.getPlayersInRoom(mm.getPlayerRoom('player1')!);
    expect(players.length).toBe(2);
    expect(players.map(p => p.playerId)).toContain('player1');
    expect(players.map(p => p.playerId)).toContain('player2');
  });

  it('should get stats', () => {
    const mm = createTestMatchmaker();
    mm.joinRoom('player1', 'char1');
    mm.joinRoom('player2', 'char2');
    const stats = mm.getStats();
    expect(stats.playerCount).toBe(2);
    expect(stats.roomCount).toBe(1);
    expect(stats.hubCount).toBe(1);
    expect(stats.totalPlayersInHubs).toBe(2);
    expect(stats.totalPlayersInDungeons).toBe(0);
  });

  it('should create dungeon instances', () => {
    const mm = createTestMatchmaker();
    const roomId = mm.createDungeonInstance(0x12345678);
    const room = mm.getRoom(roomId);
    expect(room).toBeDefined();
    expect(room!.type).toBe('dungeon');
  });
});

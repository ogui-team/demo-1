// File: server/src/db/SQLiteAccountDatabase.test.ts
// SQLiteAccountDatabase Unit Tests
// Tests account authentication, character CRUD, inventory blobs, and marketplace listings.

import { SQLiteAccountDatabase } from './SQLiteAccountDatabase';

import * as path from 'node:path';
import * as fs from 'fs';

/**
 * Create a temporary database for testing.
 */
function createTestDatabase(): SQLiteAccountDatabase {
  const testDir = path.join(require('os').tmpdir(), 'aurelia_test_db');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }
  const dbPath = path.join(testDir, `test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.sqlite`);
  return new SQLiteAccountDatabase(dbPath);
}

/**
 * Test: createAccount + authenticateAccount round-trip
 */
export function testAccountCreateAndAuthenticate(): { passed: boolean; message: string } {
  const db = createTestDatabase();
  try {
    const result = db.createAccount({
      accountId: 'usr_test1',
      username: 'hero_player',
      email: 'hero@example.com',
      passwordHash: 'hashed_password_123',
    });
    if (result !== 'recorded') {
      return { passed: false, message: `❌ createAccount returned ${result}` };
    }

    const account = db.authenticateAccount('hero_player', 'hashed_password_123');
    if (!account) {
      return { passed: false, message: '❌ authenticateAccount returned null for valid credentials' };
    }
    if (account.accountId !== 'usr_test1' || account.username !== 'hero_player') {
      return {
        passed: false,
        message: `❌ authenticateAccount returned wrong data: ${account.accountId} / ${account.username}`,
      };
    }

    // Wrong password
    const wrongAuth = db.authenticateAccount('hero_player', 'wrong_password');
    if (wrongAuth !== null) {
      return { passed: false, message: '❌ authenticateAccount should return null for wrong password' };
    }

    // Non-existent user
    const noUser = db.authenticateAccount('nonexistent', 'password');
    if (noUser !== null) {
      return { passed: false, message: '❌ authenticateAccount should return null for nonexistent user' };
    }

    return {
      passed: true,
      message: '✅ Account create + authenticate: create, valid auth, wrong password, nonexistent user all correct',
    };
  } finally {
    db.close();
  }
}

/**
 * Test: createCharacter + getCharacterById + getCharactersByAccount round-trip
 */
export function testCharacterCrud(): { passed: boolean; message: string } {
  const db = createTestDatabase();
  try {
    // Setup account first
    db.createAccount({
      accountId: 'usr_char_test',
      username: 'char_tester',
      email: 'char@example.com',
      passwordHash: 'hash',
    });

    // Create character
    const result = db.createCharacter({
      characterId: 'char_hero1',
      accountId: 'usr_char_test',
      name: 'Aurelia Hero',
      archetypeId: 'frontier_ranger',
      x: 100,
      y: 50,
      z: 200,
      yaw: Math.PI / 4,
    });
    if (result !== 'recorded') {
      return { passed: false, message: `❌ createCharacter returned ${result}` };
    }

    // Get character by ID
    const char = db.getCharacterById('char_hero1');
    if (!char) {
      return { passed: false, message: '❌ getCharacterById returned null' };
    }
    if (char.name !== 'Aurelia Hero' || char.archetypeId !== 'frontier_ranger') {
      return {
        passed: false,
        message: `❌ getCharacterById returned wrong data: ${char.name} / ${char.archetypeId}`,
      };
    }
    if (Math.abs(char.x - 100) > 0.001 || Math.abs(char.y - 50) > 0.001 || Math.abs(char.z - 200) > 0.001) {
      return { passed: false, message: `❌ getCharacterById returned wrong position: ${char.x}, ${char.y}, ${char.z}` };
    }

    // Get characters by account
    const chars = db.getCharactersByAccount('usr_char_test');
    if (chars.length !== 1) {
      return { passed: false, message: `❌ getCharactersByAccount returned ${chars.length} chars, expected 1` };
    }
    if (chars[0].characterId !== 'char_hero1') {
      return { passed: false, message: `❌ getCharactersByAccount returned wrong char: ${chars[0].characterId}` };
    }

    // Deactivate character
    const deactivated = db.deactivateCharacter('char_hero1');
    if (!deactivated) {
      return { passed: false, message: '❌ deactivateCharacter returned false' };
    }

    // Verify character is no longer active
    const charsAfter = db.getCharactersByAccount('usr_char_test');
    if (charsAfter.length !== 0) {
      return { passed: false, message: `❌ getCharactersByAccount returned ${charsAfter.length} chars after deactivation, expected 0` };
    }

    return {
      passed: true,
      message: '✅ Character CRUD: create, get by ID, get by account, deactivate all correct',
    };
  } finally {
    db.close();
  }
}

/**
 * Test: saveInventoryBlob + loadInventoryBlob round-trip
 */
export function testInventoryBlob(): { passed: boolean; message: string } {
  const db = createTestDatabase();
  try {
    // Setup account + character
    db.createAccount({
      accountId: 'usr_inv_test',
      username: 'inv_tester',
      email: 'inv@example.com',
      passwordHash: 'hash',
    });
    db.createCharacter({
      characterId: 'char_inv1',
      accountId: 'usr_inv_test',
      name: 'Inv Test Char',
      archetypeId: 'frontier_ranger',
    });

    // Save inventory blob
    const gridData = Buffer.from([1, 2, 3, 4, 5, 0, 255, 128, 64, 32]);
    db.saveInventoryBlob('char_inv1', gridData, 1);

    // Load inventory blob
    const loaded = db.loadInventoryBlob('char_inv1');
    if (!loaded) {
      return { passed: false, message: '❌ loadInventoryBlob returned null' };
    }
    if (loaded.characterId !== 'char_inv1') {
      return { passed: false, message: `❌ loadInventoryBlob returned wrong charId: ${loaded.characterId}` };
    }
    if (loaded.gridVersion !== 1) {
      return { passed: false, message: `❌ loadInventoryBlob returned wrong gridVersion: ${loaded.gridVersion}` };
    }
    if (!Buffer.isBuffer(loaded.gridData)) {
      return { passed: false, message: '❌ loadInventoryBlob returned non-Buffer gridData' };
    }
    for (let i = 0; i < gridData.length; i += 1) {
      if (loaded.gridData[i] !== gridData[i]) {
        return {
          passed: false,
          message: `❌ loadInventoryBlob gridData mismatch at index ${i}: ${loaded.gridData[i]} vs ${gridData[i]}`,
        };
      }
    }

    return {
      passed: true,
      message: `✅ Inventory blob: save + load round-trip correct (${gridData.length} bytes)`,
    };
  } finally {
    db.close();
  }
}

/**
 * Test: Marketplace listing CRUD
 */
export function testMarketplaceListing(): { passed: boolean; message: string } {
  const db = createTestDatabase();
  try {
    // Setup account + character
    db.createAccount({
      accountId: 'usr_market_test',
      username: 'market_tester',
      email: 'market@example.com',
      passwordHash: 'hash',
    });
    db.createCharacter({
      characterId: 'char_market1',
      accountId: 'usr_market_test',
      name: 'Market Char',
      archetypeId: 'frontier_ranger',
    });

    // Create listing
    const result = db.createMarketplaceListing({
      listingId: 'list_001',
      sellerAccountId: 'usr_market_test',
      sellerCharacterId: 'char_market1',
      itemId: 'item_sword_01',
      itemType: 'weapon',
      priceMinor: 5000,
      currency: 'USD',
      quantity: 1,
      expiresAt: Date.now() + 86400000, // 24 hours
    });
    if (result !== 'recorded') {
      return { passed: false, message: `❌ createMarketplaceListing returned ${result}` };
    }

    // Get listing by ID
    const listing = db.getMarketplaceListingById('list_001');
    if (!listing) {
      return { passed: false, message: '❌ getMarketplaceListingById returned null' };
    }
    if (listing.itemId !== 'item_sword_01' || listing.itemType !== 'weapon') {
      return {
        passed: false,
        message: `❌ getMarketplaceListingById returned wrong data: ${listing.itemId} / ${listing.itemType}`,
      };
    }
    if (listing.priceMinor !== 5000 || listing.quantity !== 1) {
      return {
        passed: false,
        message: `❌ getMarketplaceListingById returned wrong price/qty: ${listing.priceMinor} / ${listing.quantity}`,
      };
    }
    if (listing.status !== 'active') {
      return { passed: false, message: `❌ getMarketplaceListingById returned wrong status: ${listing.status}` };
    }

    // Get active listings
    const active = db.getActiveMarketplaceListings();
    if (active.length !== 1) {
      return { passed: false, message: `❌ getActiveMarketplaceListings returned ${active.length}, expected 1` };
    }

    // Get listings by seller
    const bySeller = db.getListingsBySeller('usr_market_test');
    if (bySeller.length !== 1) {
      return { passed: false, message: `❌ getListingsBySeller returned ${bySeller.length}, expected 1` };
    }

    // Update listing status to sold
    const updated = db.updateListingStatus('list_001', 'sold');
    if (!updated) {
      return { passed: false, message: '❌ updateListingStatus returned false' };
    }

    // Verify listing is no longer active
    const activeAfter = db.getActiveMarketplaceListings();
    if (activeAfter.length !== 0) {
      return { passed: false, message: `❌ getActiveMarketplaceListings returned ${activeAfter.length} after sale, expected 0` };
    }

    return {
      passed: true,
      message: '✅ Marketplace listing: create, get by ID, get active, get by seller, update status all correct',
    };
  } finally {
    db.close();
  }
}

/**
 * Test: authenticateAccount rejects banned account
 */
export function testAccountBan(): { passed: boolean; message: string } {
  const db = createTestDatabase();
  try {
    db.createAccount({
      accountId: 'usr_banned_test',
      username: 'banned_user',
      email: 'banned@example.com',
      passwordHash: 'hash',
    });

    // Ban the account
    db.banAccount('usr_banned_test', 'Violation of terms');

    // Try to authenticate
    const account = db.authenticateAccount('banned_user', 'hash');
    if (account !== null) {
      return { passed: false, message: '❌ authenticateAccount should return null for banned account' };
    }

    return {
      passed: true,
      message: '✅ Account ban: banned account correctly rejected',
    };
  } finally {
    db.close();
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
    { name: 'Account create + authenticate', fn: testAccountCreateAndAuthenticate },
    { name: 'Character CRUD', fn: testCharacterCrud },
    { name: 'Inventory blob round-trip', fn: testInventoryBlob },
    { name: 'Marketplace listing CRUD', fn: testMarketplaceListing },
    { name: 'Account ban rejection', fn: testAccountBan },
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
  console.log('SQLiteAccountDatabase Validation');
  console.log('═══════════════════════════════════════════════════════════════\n');

  for (const test of results.tests) {
    console.log(`${test.result.passed ? '✅' : '❌'} ${test.name}: ${test.result.message}`);
  }

  console.log(`\n───────────────────────────────────────────────────────────────`);
  console.log(`Results: ${results.passed}/${results.tests.length} PASSED, ${results.failed}/${results.tests.length} FAILED`);
  console.log('═══════════════════════════════════════════════════════════════\n');

  process.exit(results.failed > 0 ? 1 : 0);
}
